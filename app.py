import re
import os
import calendar
from datetime import datetime, date, timedelta
from functools import wraps
from flask import Flask, render_template, request, jsonify, session, redirect
from sqlalchemy import func
from config import Config
from models import db, User, Account, Dish, DishHistory, SoldRecord, CookingRecord, Order, OrderItem
from ocr_handler import extract_dishes_from_image

app = Flask(__name__)
app.config.from_object(Config)
db.init_app(app)


# ==================== 错误处理 ====================

@app.errorhandler(413)
def too_large(_e):
    """文件上传超限，返回 JSON 而非 HTML"""
    return jsonify({'error': '图片总大小超过限制（最大 50MB），请减少图片数量或压缩图片'}), 413


# ==================== 认证 ====================

def login_required(f):
    """需要登录的装饰器"""
    @wraps(f)
    def decorated(*args, **kwargs):
        if 'user_id' not in session:
            return jsonify({'error': '未登录', 'need_login': True}), 401
        return f(*args, **kwargs)
    return decorated


def get_current_user():
    """获取当前登录用户"""
    if 'user_id' in session:
        return User.query.get(session['user_id'])
    return None


# ==================== 页面路由 ====================

@app.route('/')
def index():
    return render_template('index.html')


# ==================== 登录 API ====================

@app.route('/api/login', methods=['POST'])
def login():
    data = request.json
    username = data.get('username', '').strip()
    password = data.get('password', '')

    if not username or not password:
        return jsonify({'error': '用户名和密码不能为空'}), 400

    user = User.query.filter_by(username=username).first()
    if not user or not user.check_password(password):
        return jsonify({'error': '用户名或密码错误'}), 401

    session['user_id'] = user.id
    return jsonify({'message': '登录成功', 'user': user.to_dict()})


@app.route('/api/logout', methods=['POST'])
def logout():
    session.pop('user_id', None)
    return jsonify({'message': '已退出登录'})


@app.route('/api/me', methods=['GET'])
def get_me():
    user = get_current_user()
    if user:
        return jsonify({'logged_in': True, 'user': user.to_dict()})
    return jsonify({'logged_in': False})


# ==================== 账号 API ====================

@app.route('/api/accounts', methods=['GET'])
def get_accounts():
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 50, type=int)
    accounts = Account.query.order_by(Account.id).paginate(page=page, per_page=per_page, error_out=False)
    return jsonify({
        'items': [a.to_dict() for a in accounts.items],
        'total': accounts.total,
        'pages': accounts.pages,
        'current_page': accounts.page
    })


@app.route('/api/accounts', methods=['POST'])
@login_required
def create_account():
    data = request.json
    name = data.get('name', '').strip()
    if not name:
        return jsonify({'error': '账号名称不能为空'}), 400
    if Account.query.filter_by(name=name).first():
        return jsonify({'error': '账号名称已存在'}), 400
    account = Account(name=name)
    db.session.add(account)
    db.session.commit()
    return jsonify(account.to_dict()), 201


@app.route('/api/accounts/<int:account_id>', methods=['DELETE'])
@login_required
def delete_account(account_id):
    account = Account.query.get_or_404(account_id)
    # 删除关联数据
    Dish.query.filter_by(account_id=account_id).delete()
    SoldRecord.query.filter_by(account_id=account_id).delete()
    CookingRecord.query.filter_by(account_id=account_id).delete()
    db.session.delete(account)
    db.session.commit()
    return jsonify({'message': '删除成功'})


# ==================== 菜品库存 API ====================

@app.route('/api/dishes/<int:account_id>', methods=['GET'])
@login_required
def get_dishes(account_id):
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 50, type=int)
    search = request.args.get('search', '', type=str).strip()
    query = Dish.query.filter_by(account_id=account_id)
    if search:
        query = query.filter(Dish.name.ilike(f'%{search}%'))
    dishes = query.order_by(Dish.name).paginate(page=page, per_page=per_page, error_out=False)
    return jsonify({
        'items': [d.to_dict() for d in dishes.items],
        'total': dishes.total,
        'pages': dishes.pages,
        'current_page': dishes.page
    })


@app.route('/api/dishes/<int:account_id>', methods=['POST'])
@login_required
def add_or_update_dish(account_id):
    """手动添加/更新菜品库存"""
    data = request.json
    name = data.get('name', '').strip()
    quantity = data.get('quantity', 0)

    if not name:
        return jsonify({'error': '菜品名称不能为空'}), 400

    dish = Dish.query.filter_by(account_id=account_id, name=name).first()
    if dish:
        old_qty = dish.quantity
        dish.quantity = quantity
        change = quantity - old_qty
    else:
        dish = Dish(account_id=account_id, name=name, quantity=quantity)
        db.session.add(dish)
        db.session.flush()
        old_qty = 0
        change = quantity

    # 记录历史
    history = DishHistory(
        dish_id=dish.id, old_quantity=old_qty, new_quantity=quantity,
        change=change, source='manual'
    )
    db.session.add(history)
    db.session.commit()
    return jsonify(dish.to_dict())


@app.route('/api/dishes/<int:account_id>/batch', methods=['POST'])
@login_required
def batch_update_dishes(account_id):
    """
    批量更新菜品（用于文本/图片导入确认后）。

    source 类型：
    - 'adjust'（文本导入）→ 只记库存调整，不记做菜
    - 'cooked'（图片导入）→ 差值记为做菜记录
    """
    data = request.json
    dishes_data = data.get('dishes', [])
    source = data.get('source', 'adjust')
    today = date.today()
    results = []
    cooking_count = 0

    for item in dishes_data:
        name = item.get('name', '').strip()
        quantity = item.get('quantity', 0)
        if not name:
            continue

        dish = Dish.query.filter_by(account_id=account_id, name=name).first()
        if dish:
            old_qty = dish.quantity
            dish.quantity = quantity
            change = quantity - old_qty
        else:
            dish = Dish(account_id=account_id, name=name, quantity=quantity)
            db.session.add(dish)
            db.session.flush()
            old_qty = 0
            change = quantity

        # 数量增加时记做菜记录（两种导入都不记卖出）
        if change > 0:
            cooking = CookingRecord(
                account_id=account_id,
                dish_name=name,
                quantity=change,
                cooked_at=today
            )
            db.session.add(cooking)
            cooking_count += 1

        # 记录库存变动历史（source 用于区分类型）
        history = DishHistory(
            dish_id=dish.id, old_quantity=old_qty, new_quantity=quantity,
            change=change, source=source
        )
        db.session.add(history)
        results.append(dish.to_dict())

    db.session.commit()
    return jsonify({
        'dishes': results,
        'cooking_count': cooking_count,
        'total': len(results)
    })


@app.route('/api/dishes/<int:account_id>/<int:dish_id>', methods=['DELETE'])
@login_required
def delete_dish(account_id, dish_id):
    dish = Dish.query.filter_by(id=dish_id, account_id=account_id).first_or_404()
    DishHistory.query.filter_by(dish_id=dish_id).delete()
    db.session.delete(dish)
    db.session.commit()
    return jsonify({'message': '删除成功'})


@app.route('/api/dishes/<int:account_id>/<int:dish_id>/adjust', methods=['POST'])
@login_required
def adjust_dish_quantity(account_id, dish_id):
    """设置菜品库存数量，系统自动计算差值并记录做菜/卖出"""
    dish = Dish.query.filter_by(id=dish_id, account_id=account_id).first_or_404()
    data = request.json
    new_qty = int(data.get('quantity', -1))

    if new_qty < 0:
        return jsonify({'error': '请输入有效的库存数量'}), 400

    old_qty = dish.quantity
    change = new_qty - old_qty

    if change == 0:
        return jsonify({'error': '库存数量未变化'}), 400

    dish.quantity = new_qty
    today = date.today()

    # 增加库存 → 记录做菜
    if change > 0:
        cooking = CookingRecord(
            account_id=account_id,
            dish_name=dish.name,
            quantity=change,
            cooked_at=today
        )
        db.session.add(cooking)

    # 减少库存 → 记录卖出
    if change < 0:
        sold = SoldRecord(
            account_id=account_id,
            dish_name=dish.name,
            quantity=abs(change),
            sold_at=today
        )
        db.session.add(sold)

    history = DishHistory(
        dish_id=dish.id, old_quantity=old_qty, new_quantity=dish.quantity,
        change=change, source='adjust'
    )
    db.session.add(history)
    db.session.commit()
    return jsonify(dish.to_dict())


# ==================== 菜品管理 API ====================

@app.route('/api/dish-manage', methods=['GET'])
@login_required
def get_all_dishes_for_manage():
    """获取所有菜品（按 sort_order 降序排列），用于菜品管理"""
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 50, type=int)
    search = request.args.get('search', '', type=str).strip()

    # 按菜品名称聚合，取最大 sort_order
    query = db.session.query(
        Dish.name,
        func.max(Dish.sort_order).label('sort_order'),
        func.sum(Dish.quantity).label('total_qty'),
        func.count(Dish.id).label('account_count')
    ).group_by(Dish.name)
    if search:
        query = query.having(Dish.name.ilike(f'%{search}%'))
    query = query.order_by(func.max(Dish.sort_order).desc(), Dish.name)

    # 手动分页
    total = query.count()
    items = query.offset((page - 1) * per_page).limit(per_page).all()

    result = []
    for name, sort_order, total_qty, account_count in items:
        result.append({
            'name': name,
            'sort_order': sort_order or 0,
            'total_quantity': int(total_qty),
            'account_count': account_count
        })

    return jsonify({
        'items': result,
        'total': total,
        'pages': (total + per_page - 1) // per_page,
        'current_page': page
    })


@app.route('/api/dish-manage/sort', methods=['POST'])
@login_required
def update_dish_sort():
    """
    批量更新菜品排序。
    body: { "orders": [{"name": "菜品名", "sort_order": 100}, ...] }
    """
    data = request.json
    orders = data.get('orders', [])

    for item in orders:
        name = item.get('name', '').strip()
        sort_order = item.get('sort_order', 0)
        if not name:
            continue
        # 更新该菜品在所有账号中的 sort_order
        Dish.query.filter_by(name=name).update({'sort_order': sort_order})

    db.session.commit()
    return jsonify({'message': '排序更新成功', 'count': len(orders)})


@app.route('/api/dish-manage/pin', methods=['POST'])
@login_required
def pin_dish():
    """置顶菜品：将其 sort_order 设为当前最大值 + 1"""
    data = request.json
    name = data.get('name', '').strip()
    if not name:
        return jsonify({'error': '菜品名称不能为空'}), 400

    max_order = db.session.query(func.max(Dish.sort_order)).scalar() or 0
    Dish.query.filter_by(name=name).update({'sort_order': max_order + 1})
    db.session.commit()
    return jsonify({'message': f'已置顶「{name}」', 'sort_order': max_order + 1})


# ==================== 卖出记录 API ====================

@app.route('/api/sold/<int:account_id>', methods=['GET'])
@login_required
def get_sold_records(account_id):
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 20, type=int)
    records = SoldRecord.query.filter_by(account_id=account_id)\
        .order_by(SoldRecord.sold_at.desc())\
        .paginate(page=page, per_page=per_page, error_out=False)
    return jsonify({
        'records': [r.to_dict() for r in records.items],
        'total': records.total,
        'pages': records.pages,
        'current_page': records.page
    })


@app.route('/api/sold/<int:account_id>', methods=['POST'])
@login_required
def add_sold_record(account_id):
    """添加卖出记录，同时扣减库存"""
    data = request.json
    dish_name = data.get('dish_name', '').strip()
    quantity = data.get('quantity', 0)
    sold_date = data.get('sold_at', date.today().isoformat())

    if not dish_name or quantity <= 0:
        return jsonify({'error': '菜品名称和数量不能为空'}), 400

    # 创建卖出记录
    record = SoldRecord(
        account_id=account_id,
        dish_name=dish_name,
        quantity=quantity,
        sold_at=sold_date if isinstance(sold_date, date) else datetime.strptime(sold_date, '%Y-%m-%d').date()
    )
    db.session.add(record)

    # 扣减库存
    dish = Dish.query.filter_by(account_id=account_id, name=dish_name).first()
    if dish:
        old_qty = dish.quantity
        dish.quantity = max(0, dish.quantity - quantity)
        history = DishHistory(
            dish_id=dish.id, old_quantity=old_qty, new_quantity=dish.quantity,
            change=-quantity, source='sold'
        )
        db.session.add(history)

    db.session.commit()
    return jsonify(record.to_dict()), 201


@app.route('/api/sold/<int:account_id>/<int:record_id>', methods=['DELETE'])
@login_required
def delete_sold_record(account_id, record_id):
    record = SoldRecord.query.filter_by(id=record_id, account_id=account_id).first_or_404()
    # 恢复库存
    dish = Dish.query.filter_by(account_id=account_id, name=record.dish_name).first()
    if dish:
        dish.quantity += record.quantity
    db.session.delete(record)
    db.session.commit()
    return jsonify({'message': '删除成功，库存已恢复'})


# ==================== 做菜记录 API ====================

@app.route('/api/cooking/<int:account_id>', methods=['POST'])
@login_required
def add_cooking_record(account_id):
    """添加做菜记录"""
    data = request.json
    dish_name = data.get('dish_name', '').strip()
    quantity = data.get('quantity', 0)
    cooked_date = data.get('cooked_at', date.today().isoformat())

    if not dish_name or quantity <= 0:
        return jsonify({'error': '菜品名称和数量不能为空'}), 400

    record = CookingRecord(
        account_id=account_id,
        dish_name=dish_name,
        quantity=quantity,
        cooked_at=cooked_date if isinstance(cooked_date, date) else datetime.strptime(cooked_date, '%Y-%m-%d').date()
    )
    db.session.add(record)

    # 同步增加库存
    dish = Dish.query.filter_by(account_id=account_id, name=dish_name).first()
    if dish:
        old_qty = dish.quantity
        dish.quantity += quantity
    else:
        dish = Dish(account_id=account_id, name=dish_name, quantity=quantity)
        db.session.add(dish)
        db.session.flush()
        old_qty = 0

    history = DishHistory(
        dish_id=dish.id, old_quantity=old_qty, new_quantity=dish.quantity,
        change=quantity, source='cooked'
    )
    db.session.add(history)
    db.session.commit()
    return jsonify(record.to_dict()), 201


# ==================== 操作日志 API ====================

@app.route('/api/logs', methods=['GET'])
@login_required
def get_logs():
    """获取统一操作日志（做菜、卖出、库存调整）"""
    account_id = request.args.get('account_id', type=int)
    log_type = request.args.get('type', '')  # cooking/sold/adjust/空
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 50, type=int)

    logs = []

    # 查询做菜记录
    if not log_type or log_type == 'cooking':
        q = CookingRecord.query
        if account_id:
            q = q.filter_by(account_id=account_id)
        for r in q.all():
            account = Account.query.get(r.account_id)
            logs.append({
                'id': r.id,
                'type': 'cooking',
                'type_label': '🍳 做菜',
                'account_id': r.account_id,
                'account_name': account.name if account else '未知',
                'dish_name': r.dish_name,
                'quantity': r.quantity,
                'quantity_display': f'+{r.quantity}',
                'date': r.cooked_at.strftime('%Y-%m-%d'),
                'created_at': r.created_at.strftime('%Y-%m-%d %H:%M:%S')
            })

    # 查询卖出记录
    if not log_type or log_type == 'sold':
        q = SoldRecord.query
        if account_id:
            q = q.filter_by(account_id=account_id)
        for r in q.all():
            account = Account.query.get(r.account_id)
            logs.append({
                'id': r.id,
                'type': 'sold',
                'type_label': '💰 卖出',
                'account_id': r.account_id,
                'account_name': account.name if account else '未知',
                'dish_name': r.dish_name,
                'quantity': r.quantity,
                'quantity_display': f'-{r.quantity}',
                'date': r.sold_at.strftime('%Y-%m-%d'),
                'created_at': r.created_at.strftime('%Y-%m-%d %H:%M:%S')
            })

    # 查询库存调整记录
    if not log_type or log_type == 'adjust':
        q = DishHistory.query.filter_by(source='adjust')
        if account_id:
            q = q.join(Dish).filter(Dish.account_id == account_id)
        for h in q.all():
            dish = Dish.query.get(h.dish_id)
            if not dish:
                continue
            account = Account.query.get(dish.account_id)
            logs.append({
                'id': h.id,
                'type': 'adjust',
                'type_label': '⚙️ 调整',
                'account_id': dish.account_id,
                'account_name': account.name if account else '未知',
                'dish_name': dish.name,
                'quantity': h.change,
                'quantity_display': f'{h.old_quantity}→{h.new_quantity}',
                'date': h.recorded_at.strftime('%Y-%m-%d'),
                'created_at': h.recorded_at.strftime('%Y-%m-%d %H:%M:%S')
            })

    # 按创建时间倒序排序
    logs.sort(key=lambda x: x['created_at'], reverse=True)

    # 手动分页
    total = len(logs)
    start = (page - 1) * per_page
    end = start + per_page
    page_logs = logs[start:end]

    return jsonify({
        'items': page_logs,
        'total': total,
        'pages': (total + per_page - 1) // per_page,
        'current_page': page
    })


@app.route('/api/logs/undo', methods=['POST'])
@login_required
def undo_logs():
    """批量撤销操作日志"""
    data = request.json
    logs_to_undo = data.get('logs', [])
    undone_count = 0

    for item in logs_to_undo:
        log_type = item.get('type')
        log_id = item.get('id')

        if log_type == 'cooking':
            record = CookingRecord.query.get(log_id)
            if record:
                # 减少库存
                dish = Dish.query.filter_by(
                    account_id=record.account_id, name=record.dish_name
                ).first()
                if dish:
                    dish.quantity = max(0, dish.quantity - record.quantity)
                db.session.delete(record)
                undone_count += 1

        elif log_type == 'sold':
            record = SoldRecord.query.get(log_id)
            if record:
                # 增加库存
                dish = Dish.query.filter_by(
                    account_id=record.account_id, name=record.dish_name
                ).first()
                if dish:
                    dish.quantity += record.quantity
                db.session.delete(record)
                undone_count += 1

        elif log_type == 'adjust':
            history = DishHistory.query.get(log_id)
            if history:
                dish = Dish.query.get(history.dish_id)
                if dish:
                    # 恢复旧库存数量
                    dish.quantity = history.old_quantity
                db.session.delete(history)
                undone_count += 1

    db.session.commit()
    return jsonify({'message': f'成功撤销 {undone_count} 条记录', 'count': undone_count})


# ==================== 统计 API ====================

@app.route('/api/stats/<int:account_id>', methods=['GET'])
@login_required
def get_stats(account_id):
    """获取统计数据"""
    today = date.today()

    # 本周起始（周一）
    weekday = today.weekday()
    week_start = today - timedelta(days=weekday)
    # 本月起始
    month_start = today.replace(day=1)

    # 每日做菜量（今日）
    daily_cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
        CookingRecord.account_id == account_id,
        CookingRecord.cooked_at == today
    ).scalar() or 0

    # 每日卖出量（今日）
    daily_sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
        SoldRecord.account_id == account_id,
        SoldRecord.sold_at == today
    ).scalar() or 0

    # 每周做菜量
    weekly_cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
        CookingRecord.account_id == account_id,
        CookingRecord.cooked_at >= week_start
    ).scalar() or 0

    weekly_sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
        SoldRecord.account_id == account_id,
        SoldRecord.sold_at >= week_start
    ).scalar() or 0

    # 每月做菜量
    monthly_cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
        CookingRecord.account_id == account_id,
        CookingRecord.cooked_at >= month_start
    ).scalar() or 0

    monthly_sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
        SoldRecord.account_id == account_id,
        SoldRecord.sold_at >= month_start
    ).scalar() or 0

    # 菜品总量
    total_dishes = db.session.query(func.sum(Dish.quantity)).filter(
        Dish.account_id == account_id
    ).scalar() or 0

    # 菜品种类数
    dish_count = Dish.query.filter_by(account_id=account_id).count()

    # 每日趋势（最近30天）
    thirty_days_ago = today - timedelta(days=29)
    daily_trend = []
    for i in range(30):
        d = thirty_days_ago + timedelta(days=i)
        cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
            CookingRecord.account_id == account_id,
            CookingRecord.cooked_at == d
        ).scalar() or 0
        sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
            SoldRecord.account_id == account_id,
            SoldRecord.sold_at == d
        ).scalar() or 0
        daily_trend.append({
            'date': d.isoformat(),
            'cooked': int(cooked),
            'sold': int(sold)
        })

    return jsonify({
        'today': {'cooked': int(daily_cooked), 'sold': int(daily_sold)},
        'week': {'cooked': int(weekly_cooked), 'sold': int(weekly_sold)},
        'month': {'cooked': int(monthly_cooked), 'sold': int(monthly_sold)},
        'total_quantity': int(total_dishes),
        'dish_count': dish_count,
        'daily_trend': daily_trend
    })


def get_last_updated(account_id=None):
    """获取最新操作日志时间（做菜/卖出/调整中最新的 created_at）"""
    times = []
    for model, field in [(CookingRecord, 'created_at'), (SoldRecord, 'created_at'), (DishHistory, 'recorded_at')]:
        q = db.session.query(func.max(getattr(model, field)))
        if account_id and hasattr(model, 'account_id'):
            q = q.filter(model.account_id == account_id)
        t = q.scalar()
        if t:
            times.append(t)
    return max(times).strftime('%Y-%m-%d %H:%M:%S') if times else None


@app.route('/api/stats/all', methods=['GET'])
def get_all_stats():
    """获取所有账号的汇总统计（含每日、每周、每月）"""
    accounts = Account.query.all()
    result = []
    today = date.today()
    week_start = today - timedelta(days=today.weekday())
    month_start = today.replace(day=1)
    last_updated = get_last_updated()

    for acc in accounts:
        total = db.session.query(func.sum(Dish.quantity)).filter(
            Dish.account_id == acc.id
        ).scalar() or 0

        daily_cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
            CookingRecord.account_id == acc.id,
            CookingRecord.cooked_at == today
        ).scalar() or 0

        daily_sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
            SoldRecord.account_id == acc.id,
            SoldRecord.sold_at == today
        ).scalar() or 0

        weekly_cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
            CookingRecord.account_id == acc.id,
            CookingRecord.cooked_at >= week_start
        ).scalar() or 0

        weekly_sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
            SoldRecord.account_id == acc.id,
            SoldRecord.sold_at >= week_start
        ).scalar() or 0

        monthly_cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
            CookingRecord.account_id == acc.id,
            CookingRecord.cooked_at >= month_start
        ).scalar() or 0

        monthly_sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
            SoldRecord.account_id == acc.id,
            SoldRecord.sold_at >= month_start
        ).scalar() or 0

        result.append({
            'account': acc.to_dict(),
            'total_quantity': int(total),
            'dish_count': Dish.query.filter_by(account_id=acc.id).count(),
            'daily_cooked': int(daily_cooked),
            'daily_sold': int(daily_sold),
            'weekly_cooked': int(weekly_cooked),
            'weekly_sold': int(weekly_sold),
            'monthly_cooked': int(monthly_cooked),
            'monthly_sold': int(monthly_sold)
        })

    return jsonify({'accounts': result, 'last_updated': last_updated})


@app.route('/api/stats/trend', methods=['GET'])
def get_stats_trend():
    """获取做菜/卖出趋势数据（所有账号汇总）

    参数:
        period: daily（本月每日）/ weekly（本月按周）/ monthly（本年按月）
    """
    period = request.args.get('period', 'daily')
    today = date.today()

    if period == 'daily':
        # 本月1号到月末，横坐标显示完整日期，未来日期数据为0
        month_days = calendar.monthrange(today.year, today.month)[1]
        month_start = today.replace(day=1)
        data = []
        for day in range(1, month_days + 1):
            d = date(today.year, today.month, day)
            cooked, sold = 0, 0
            if d <= today:
                cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
                    CookingRecord.cooked_at == d
                ).scalar() or 0
                sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
                    SoldRecord.sold_at == d
                ).scalar() or 0
            data.append({
                'label': f'{today.month}/{day}',
                'cooked': int(cooked),
                'sold': int(sold)
            })

    elif period == 'weekly':
        # 本月覆盖的所有周，横坐标显示完整，未来周数据为0
        data = []
        month_start = today.replace(day=1)
        month_days = calendar.monthrange(today.year, today.month)[1]
        month_end_date = date(today.year, today.month, month_days)

        # 从本月1号所在周的周一开始
        first_monday = month_start - timedelta(days=month_start.weekday())
        if first_monday < month_start:
            first_monday = month_start

        week_start = first_monday
        while week_start <= month_end_date:
            week_end = week_start + timedelta(days=6)

            # 只统计本月范围内的数据
            actual_start = max(week_start, month_start)
            actual_end = min(week_end, month_end_date)

            cooked, sold = 0, 0
            if actual_start <= today:
                query_end = min(actual_end, today)
                cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
                    CookingRecord.cooked_at >= actual_start,
                    CookingRecord.cooked_at <= query_end
                ).scalar() or 0
                sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
                    SoldRecord.sold_at >= actual_start,
                    SoldRecord.sold_at <= query_end
                ).scalar() or 0

            data.append({
                'label': f'{week_start.strftime("%m/%d")}',
                'cooked': int(cooked),
                'sold': int(sold)
            })
            week_start += timedelta(weeks=1)

    elif period == 'monthly':
        # 全年1-12月，横坐标显示完整，未来月数据为0
        data = []
        year = today.year
        for month in range(1, 13):
            cooked, sold = 0, 0
            if month <= today.month:
                month_start = date(year, month, 1)
                if month == today.month:
                    month_end = today
                elif month == 12:
                    month_end = date(year + 1, 1, 1) - timedelta(days=1)
                else:
                    month_end = date(year, month + 1, 1) - timedelta(days=1)

                cooked = db.session.query(func.sum(CookingRecord.quantity)).filter(
                    CookingRecord.cooked_at >= month_start,
                    CookingRecord.cooked_at <= month_end
                ).scalar() or 0
                sold = db.session.query(func.sum(SoldRecord.quantity)).filter(
                    SoldRecord.sold_at >= month_start,
                    SoldRecord.sold_at <= month_end
                ).scalar() or 0

            data.append({
                'label': f'{month}月',
                'cooked': int(cooked),
                'sold': int(sold)
            })
    else:
        return jsonify({'error': '无效的 period 参数，支持 daily/weekly/monthly'}), 400

    return jsonify({'period': period, 'data': data})


@app.route('/api/stats/dishes', methods=['GET'])
def get_dish_stats():
    """
    获取菜品统计（按菜品名称聚合，支持按账号筛选）。

    参数:
        account_id: 可选，指定账号ID；不传则返回所有账号的汇总
        page: 页码，默认1
        per_page: 每页数量，默认50

    返回每种菜品的:
        - 当前库存总量
        - 本日/本周/本月的做菜和卖出数据
    """
    account_id = request.args.get('account_id', type=int)
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 50, type=int)
    search = request.args.get('search', '', type=str).strip()
    today = date.today()
    # 本周起始（周一）
    week_start = today - timedelta(days=today.weekday())
    # 本月起始
    month_start = today.replace(day=1)

    def build_stats(acc_id=None):
        """返回 {dish_name: {'day_cooked': N, 'day_sold': N, 'week_cooked': N, 'week_sold': N, 'month_cooked': N, 'month_sold': N}}"""
        default = {'day_cooked': 0, 'day_sold': 0, 'week_cooked': 0, 'week_sold': 0, 'month_cooked': 0, 'month_sold': 0}
        stats = {}

        def _query_cooked(start):
            q = db.session.query(
                CookingRecord.dish_name,
                func.sum(CookingRecord.quantity)
            ).filter(CookingRecord.cooked_at >= start)
            if acc_id:
                q = q.filter(CookingRecord.account_id == acc_id)
            return q.group_by(CookingRecord.dish_name).all()

        def _query_sold(start):
            q = db.session.query(
                SoldRecord.dish_name,
                func.sum(SoldRecord.quantity)
            ).filter(SoldRecord.sold_at >= start)
            if acc_id:
                q = q.filter(SoldRecord.account_id == acc_id)
            return q.group_by(SoldRecord.dish_name).all()

        # 本日做菜
        for dish_name, qty in _query_cooked(today):
            stats.setdefault(dish_name, dict(default))
            stats[dish_name]['day_cooked'] = int(qty)

        # 本日卖出
        for dish_name, qty in _query_sold(today):
            stats.setdefault(dish_name, dict(default))
            stats[dish_name]['day_sold'] = int(qty)

        # 本周做菜
        for dish_name, qty in _query_cooked(week_start):
            stats.setdefault(dish_name, dict(default))
            stats[dish_name]['week_cooked'] = int(qty)

        # 本周卖出
        for dish_name, qty in _query_sold(week_start):
            stats.setdefault(dish_name, dict(default))
            stats[dish_name]['week_sold'] = int(qty)

        # 本月做菜
        for dish_name, qty in _query_cooked(month_start):
            stats.setdefault(dish_name, dict(default))
            stats[dish_name]['month_cooked'] = int(qty)

        # 本月卖出
        for dish_name, qty in _query_sold(month_start):
            stats.setdefault(dish_name, dict(default))
            stats[dish_name]['month_sold'] = int(qty)

        return stats

    if account_id:
        # 单个账号的菜品统计
        query = Dish.query.filter_by(account_id=account_id)
        if search:
            query = query.filter(Dish.name.ilike(f'%{search}%'))
        query = query.order_by(Dish.sort_order.desc(), Dish.quantity.desc())
        total = query.count()
        dishes = query.offset((page - 1) * per_page).limit(per_page).all()

        account = Account.query.get(account_id)
        account_name = account.name if account else '未知'

        all_stats = build_stats(account_id)
        result = []
        for d in dishes:
            s = all_stats.get(d.name, {'day_cooked': 0, 'day_sold': 0, 'week_cooked': 0, 'week_sold': 0, 'month_cooked': 0, 'month_sold': 0})
            result.append({
                'name': d.name,
                'quantity': d.quantity,
                'day_cooked': s['day_cooked'],
                'day_sold': s['day_sold'],
                'week_cooked': s['week_cooked'],
                'week_sold': s['week_sold'],
                'month_cooked': s['month_cooked'],
                'month_sold': s['month_sold'],
                'account_id': account_id,
                'account_name': account_name
            })

        # 获取汇总数据
        total_quantity = db.session.query(func.sum(Dish.quantity)).filter(Dish.account_id == account_id).scalar() or 0
        dish_count = Dish.query.filter_by(account_id=account_id).count()

        return jsonify({
            'dishes': result,
            'account_filter': account_name,
            'total_quantity': int(total_quantity),
            'dish_count': dish_count,
            'total': total,
            'pages': (total + per_page - 1) // per_page,
            'current_page': page,
            'last_updated': get_last_updated(account_id)
        })
    else:
        # 所有账号汇总：按菜品名称聚合
        query = db.session.query(
            Dish.name,
            func.sum(Dish.quantity).label('total_qty'),
            func.count(Dish.id).label('account_count'),
            func.max(Dish.sort_order).label('sort_order')
        ).group_by(Dish.name)
        if search:
            query = query.having(Dish.name.ilike(f'%{search}%'))
        query = query.order_by(func.max(Dish.sort_order).desc(), func.sum(Dish.quantity).desc())

        total = query.count()
        all_dishes = query.offset((page - 1) * per_page).limit(per_page).all()

        all_stats = build_stats()
        result = []
        for name, total_qty, account_count, sort_order in all_dishes:
            s = all_stats.get(name, {'day_cooked': 0, 'day_sold': 0, 'week_cooked': 0, 'week_sold': 0, 'month_cooked': 0, 'month_sold': 0})
            result.append({
                'name': name,
                'total_quantity': int(total_qty),
                'account_count': account_count,
                'day_cooked': s['day_cooked'],
                'day_sold': s['day_sold'],
                'week_cooked': s['week_cooked'],
                'week_sold': s['week_sold'],
                'month_cooked': s['month_cooked'],
                'month_sold': s['month_sold']
            })

        # 获取汇总数据
        total_quantity = db.session.query(func.sum(Dish.quantity)).scalar() or 0
        dish_count = db.session.query(Dish.name).distinct().count()

        return jsonify({
            'dishes': result,
            'account_filter': '全部账号',
            'total_quantity': int(total_quantity),
            'dish_count': dish_count,
            'total': total,
            'pages': (total + per_page - 1) // per_page,
            'current_page': page,
            'last_updated': get_last_updated()
        })


@app.route('/api/dish-stock/detail', methods=['GET'])
def get_dish_stock_detail():
    """
    获取指定菜品在各账号的库存明细。
    参数: name - 菜品名称
    返回每个账号的库存数量、最后更新时间、本日做菜/卖出数据。
    """
    dish_name = request.args.get('name', '').strip()
    if not dish_name:
        return jsonify({'error': '菜品名称不能为空'}), 400

    today = date.today()

    # 查询该菜品在所有账号的库存
    dishes = Dish.query.filter_by(name=dish_name).all()
    accounts_map = {}
    for d in dishes:
        account = Account.query.get(d.account_id)
        accounts_map[d.account_id] = {
            'account_id': d.account_id,
            'account_name': account.name if account else '未知',
            'quantity': d.quantity,
            'updated_at': d.updated_at.strftime('%Y-%m-%d %H:%M:%S') if d.updated_at else '',
            'day_cooked': 0,
            'day_sold': 0
        }

    # 查询本日做菜数据
    cooked_records = db.session.query(
        CookingRecord.account_id,
        func.sum(CookingRecord.quantity)
    ).filter(
        CookingRecord.dish_name == dish_name,
        CookingRecord.cooked_at == today
    ).group_by(CookingRecord.account_id).all()

    for acc_id, qty in cooked_records:
        if acc_id in accounts_map:
            accounts_map[acc_id]['day_cooked'] = int(qty)

    # 查询本日卖出数据
    sold_records = db.session.query(
        SoldRecord.account_id,
        func.sum(SoldRecord.quantity)
    ).filter(
        SoldRecord.dish_name == dish_name,
        SoldRecord.sold_at == today
    ).group_by(SoldRecord.account_id).all()

    for acc_id, qty in sold_records:
        if acc_id in accounts_map:
            accounts_map[acc_id]['day_sold'] = int(qty)

    result = list(accounts_map.values())
    result.sort(key=lambda x: x['quantity'], reverse=True)

    return jsonify({
        'dish_name': dish_name,
        'accounts': result
    })


# ==================== 文本导入 API ====================

@app.route('/api/import/parse', methods=['POST'])
@login_required
def parse_import_text():
    """解析粘贴的文本，提取菜品名称和数量"""
    data = request.json
    text = data.get('text', '')

    if not text.strip():
        return jsonify({'error': '文本内容不能为空'}), 400

    dishes = parse_dish_text(text)
    return jsonify({
        'dishes': dishes,
        'count': len(dishes)
    })


def parse_dish_text(text: str) -> list[dict]:
    """
    解析文本，提取菜品名称和数量。

    支持的格式：
    - "菜品名 x123" / "菜品名 X123"
    - "菜品名：123" / "菜品名:123"
    - "菜品名 123个" / "菜品名 123份"
    - "菜品名 123"
    - "123 菜品名"
    - 每行一个菜品
    """
    dishes = []
    seen = {}

    lines = text.strip().split('\n')

    # 模式列表（按优先级排列）
    patterns = [
        # "菜品名 x123" / "菜品名 X123"
        re.compile(r'^(.+?)\s*[xX×]\s*(\d+)\s*$'),
        # "菜品名：123" / "菜品名:123"
        re.compile(r'^(.+?)\s*[:：]\s*(\d+)\s*$'),
        # "菜品名 123个" / "菜品名 123份"
        re.compile(r'^(.+?)\s+(\d+)\s*[个份只碗盘杯瓶袋包箱件]\s*$'),
        # "菜品名 123"（名称后面直接跟数字）
        re.compile(r'^(.+?)\s+(\d+)\s*$'),
        # "123 菜品名"（数字在前面）
        re.compile(r'^(\d+)\s+(.+?)\s*$'),
    ]

    for line in lines:
        line = line.strip()
        if not line or len(line) < 2:
            continue

        # 跳过明显不是菜品的行
        skip_keywords = ['合计', '总计', '总数', '库存', '背包', '仓库', '页', 'page', '---', '===', '名称', '数量']
        if any(kw in line.lower() for kw in skip_keywords):
            continue

        for i, pattern in enumerate(patterns):
            m = pattern.match(line)
            if m:
                if i == 4:  # 数字在前面的模式
                    quantity = int(m.group(1))
                    name = m.group(2).strip()
                else:
                    name = m.group(1).strip()
                    quantity = int(m.group(2))

                # 清理名称
                name = re.sub(r'^[\s\d\-—·.。]+', '', name)
                name = re.sub(r'[\s\-—·.。]+$', '', name)
                name = name.strip()

                if len(name) >= 1 and quantity > 0:
                    if name in seen:
                        seen[name] += quantity
                    else:
                        seen[name] = quantity
                break

    for name, quantity in seen.items():
        dishes.append({'name': name, 'quantity': quantity})

    return dishes


@app.route('/api/import/image', methods=['POST'])
@login_required
def parse_import_image():
    """
    上传仓库截图（支持多张），通过 OCR 识别菜品名称和数量。

    接收 multipart/form-data：
    - 'images'：一个或多个图片文件
    - cols（列数，默认5）、rows（行数，默认2）
    - account_id（可选，用于模糊匹配已有的菜品名称）
    """
    files = request.files.getlist('images')
    if not files or all(not f.filename for f in files):
        return jsonify({'error': '请上传图片'}), 400

    # 过滤有效文件
    valid_files = [f for f in files if f.filename]
    if not valid_files:
        return jsonify({'error': '请选择图片文件'}), 400

    # 检查文件类型和大小
    allowed_exts = {'.png', '.jpg', '.jpeg', '.bmp', '.gif'}
    for file in valid_files:
        ext = os.path.splitext(file.filename)[1].lower()
        if ext not in allowed_exts:
            return jsonify({'error': f'文件 {file.filename} 格式不支持，仅支持 PNG/JPG/BMP/GIF'}), 400
        file.seek(0, os.SEEK_END)
        if file.tell() > 20 * 1024 * 1024:
            return jsonify({'error': f'文件 {file.filename} 大小超过 20MB'}), 400
        file.seek(0)

    cols = request.form.get('cols', 5, type=int)
    rows = request.form.get('rows', 2, type=int)

    # 获取当前账号已有的菜品名称列表，用于 OCR 模糊匹配纠正
    account_id = request.form.get('account_id', type=int)
    known_dishes = []
    if account_id:
        known_dishes = [d.name for d in Dish.query.filter_by(account_id=account_id).all()]
    else:
        known_dishes = [d.name for d in Dish.query.all()]

    # 保存临时文件
    tmp_dir = os.path.join(os.path.dirname(__file__), 'uploads')
    os.makedirs(tmp_dir, exist_ok=True)

    tmp_paths = []
    all_dishes = []

    try:
        for file in valid_files:
            ext = os.path.splitext(file.filename)[1].lower()
            tmp_path = os.path.join(tmp_dir, f'tmp_ocr_{datetime.now().strftime("%Y%m%d%H%M%S%f")}{ext}')
            file.save(tmp_path)
            tmp_paths.append(tmp_path)

            dishes = extract_dishes_from_image(tmp_path, cols=cols, rows=rows,
                                               known_dishes=known_dishes)
            all_dishes.extend(dishes)

        # 去重：相同菜品只保留一个（优先保留数量 > 0 的）
        merged = {}
        for d in all_dishes:
            name = d['name']
            qty = d.get('quantity', 0)
            if name not in merged:
                merged[name] = qty
            elif qty > 0 and merged[name] == 0:
                # 之前保留的没数量，现在这个有，替换
                merged[name] = qty

        result_dishes = [{'name': name, 'quantity': qty} for name, qty in merged.items()]

        return jsonify({
            'dishes': result_dishes,
            'count': len(result_dishes),
            'image_count': len(valid_files)
        })
    except Exception as e:
        return jsonify({'error': f'识别失败: {str(e)}'}), 500
    finally:
        # 清理临时文件
        for path in tmp_paths:
            if os.path.exists(path):
                os.remove(path)


# ==================== 订单 API ====================

@app.route('/api/orders', methods=['GET'])
def get_orders():
    """获取订单列表，进行中→排单中→已完成"""
    page = request.args.get('page', 1, type=int)
    per_page = request.args.get('per_page', 20, type=int)
    status_order = db.case(
        (Order.status == 'in_progress', 0),
        (Order.status == 'queued', 1),
        (Order.status == 'completed', 2),
        else_=3
    )
    orders = Order.query.order_by(
        status_order, Order.sort_order.desc(), Order.created_at.desc()
    ).paginate(page=page, per_page=per_page, error_out=False)
    return jsonify({
        'items': [o.to_dict() for o in orders.items],
        'total': orders.total,
        'pages': orders.pages,
        'current_page': orders.page
    })


@app.route('/api/orders', methods=['POST'])
@login_required
def create_order():
    """创建订单（含子项）"""
    data = request.json
    customer_name = data.get('customer_name', '').strip()
    payment_type = data.get('payment_type', 'gold')
    status = data.get('status', 'queued')
    note = data.get('note', '').strip()
    items = data.get('items', [])

    if status not in ('queued', 'in_progress', 'completed'):
        status = 'queued'

    if not customer_name:
        return jsonify({'error': '客户名称不能为空'}), 400
    if not items:
        return jsonify({'error': '至少添加一个菜品'}), 400

    max_order = db.session.query(func.max(Order.sort_order)).scalar() or 0

    order = Order(
        customer_name=customer_name,
        payment_type=payment_type,
        status=status,
        note=note,
        sort_order=max_order + 1
    )
    if status == 'completed':
        order.completed_at = datetime.now()
    db.session.add(order)
    db.session.flush()

    for item in items:
        dish_name = item.get('dish_name', '').strip()
        quantity = int(item.get('quantity', 0))
        if dish_name and quantity > 0:
            db.session.add(OrderItem(
                order_id=order.id,
                dish_name=dish_name,
                quantity=quantity,
                delivered_qty=int(item.get('delivered_qty', 0))
            ))

    db.session.commit()
    return jsonify(order.to_dict()), 201


@app.route('/api/orders/<int:order_id>', methods=['PUT'])
@login_required
def update_order(order_id):
    """更新订单信息（含子项）"""
    order = Order.query.get_or_404(order_id)
    data = request.json

    if 'customer_name' in data:
        order.customer_name = data['customer_name'].strip()
    if 'payment_type' in data:
        order.payment_type = data['payment_type']
    if 'status' in data and data['status'] in ('queued', 'in_progress', 'completed'):
        order.status = data['status']
        if data['status'] == 'completed' and not order.completed_at:
            order.completed_at = datetime.now()
        elif data['status'] != 'completed':
            order.completed_at = None
    if 'note' in data:
        order.note = data['note'].strip()

    # 如果传了 items，替换所有子项
    if 'items' in data:
        OrderItem.query.filter_by(order_id=order.id).delete()
        for item in data['items']:
            dish_name = item.get('dish_name', '').strip()
            quantity = int(item.get('quantity', 0))
            if dish_name and quantity > 0:
                db.session.add(OrderItem(
                    order_id=order.id,
                    dish_name=dish_name,
                    quantity=quantity,
                    delivered_qty=int(item.get('delivered_qty', 0))
                ))

    db.session.commit()
    return jsonify(order.to_dict())


@app.route('/api/orders/<int:order_id>', methods=['DELETE'])
@login_required
def delete_order(order_id):
    """删除订单"""
    order = Order.query.get_or_404(order_id)
    db.session.delete(order)
    db.session.commit()
    return jsonify({'message': '删除成功'})


@app.route('/api/orders/item/<int:item_id>/deliver', methods=['POST'])
@login_required
def update_item_delivery(item_id):
    """更新子项交付数量"""
    item = OrderItem.query.get_or_404(item_id)
    data = request.json
    item.delivered_qty = max(0, min(int(data.get('delivered_qty', 0)), item.quantity))
    db.session.commit()
    return jsonify(item.order.to_dict())


@app.route('/api/orders/<int:order_id>/complete', methods=['POST'])
@login_required
def complete_order(order_id):
    """完成订单（所有子项设为满交付）"""
    order = Order.query.get_or_404(order_id)
    for item in order.items:
        item.delivered_qty = item.quantity
    order.status = 'completed'
    order.completed_at = datetime.now()
    db.session.commit()
    return jsonify(order.to_dict())


@app.route('/api/orders/<int:order_id>/reopen', methods=['POST'])
@login_required
def reopen_order(order_id):
    """重新打开已完成的订单"""
    order = Order.query.get_or_404(order_id)
    order.status = 'in_progress'
    order.completed_at = None
    db.session.commit()
    return jsonify(order.to_dict())


@app.route('/api/orders/<int:order_id>/status', methods=['POST'])
@login_required
def update_order_status(order_id):
    """手动调整订单状态"""
    order = Order.query.get_or_404(order_id)
    data = request.json
    new_status = data.get('status', '')
    if new_status not in ('queued', 'in_progress', 'completed'):
        return jsonify({'error': '无效的状态值'}), 400
    order.status = new_status
    if new_status == 'completed':
        order.completed_at = datetime.now()
    else:
        order.completed_at = None
    db.session.commit()
    return jsonify(order.to_dict())


@app.route('/api/orders/sort', methods=['POST'])
@login_required
def update_order_sort():
    """批量更新订单排序"""
    data = request.json
    for item in data.get('orders', []):
        oid = item.get('id')
        sort_order = item.get('sort_order', 0)
        if oid:
            Order.query.filter_by(id=oid).update({'sort_order': sort_order})
    db.session.commit()
    return jsonify({'message': '排序更新成功'})


@app.route('/api/orders/stats', methods=['GET'])
def get_order_stats():
    """订单统计（公开接口）"""
    total = Order.query.count()
    completed = Order.query.filter_by(status='completed').count()
    in_progress = Order.query.filter_by(status='in_progress').count()
    queued = Order.query.filter_by(status='queued').count()

    # 从子项汇总
    total_qty = db.session.query(func.sum(OrderItem.quantity)).scalar() or 0
    total_delivered = db.session.query(func.sum(OrderItem.delivered_qty)).scalar() or 0

    # 按支付类型统计订单数
    gold_count = Order.query.filter_by(payment_type='gold').count()
    cash_count = Order.query.filter_by(payment_type='cash').count()

    # 按支付类型统计菜品量
    gold_qty = db.session.query(func.sum(OrderItem.quantity)).join(Order).filter(
        Order.payment_type == 'gold'
    ).scalar() or 0
    cash_qty = db.session.query(func.sum(OrderItem.quantity)).join(Order).filter(
        Order.payment_type == 'cash'
    ).scalar() or 0

    # 最新订单记录更新时间
    last_update = db.session.query(func.max(Order.created_at)).scalar()

    return jsonify({
        'total': total,
        'completed': completed,
        'in_progress': in_progress,
        'queued': queued,
        'total_quantity': int(total_qty),
        'total_delivered': int(total_delivered),
        'overall_progress': round(int(total_delivered) / int(total_qty) * 100, 1) if int(total_qty) > 0 else 0,
        'gold': {'count': gold_count, 'quantity': int(gold_qty)},
        'cash': {'count': cash_count, 'quantity': int(cash_qty)},
        'last_update_time': last_update.strftime('%Y-%m-%d %H:%M:%S') if last_update else None
    })


# ==================== 初始化 ====================

with app.app_context():
    # 迁移：将 is_completed 列转为 status 列
    from sqlalchemy import inspect, text
    inspector = inspect(db.engine)
    columns = [col['name'] for col in inspector.get_columns('orders')]
    if 'is_completed' in columns and 'status' not in columns:
        with db.engine.begin() as conn:
            conn.execute(text("ALTER TABLE orders ADD COLUMN status VARCHAR(20) DEFAULT 'queued'"))
            conn.execute(text("UPDATE orders SET status = 'completed' WHERE is_completed = 1"))
            conn.execute(text("UPDATE orders SET status = 'in_progress' WHERE is_completed = 0"))
    db.create_all()


if __name__ == '__main__':
    app.run(debug=True, host='0.0.0.0', port=5000)
