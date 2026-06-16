from flask_sqlalchemy import SQLAlchemy
from datetime import datetime, date
from werkzeug.security import generate_password_hash, check_password_hash

db = SQLAlchemy()


class User(db.Model):
    """系统用户"""
    __tablename__ = 'users'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    username = db.Column(db.String(100), nullable=False, unique=True)
    password_hash = db.Column(db.String(256), nullable=False)
    is_admin = db.Column(db.Boolean, default=False)
    created_at = db.Column(db.DateTime, default=datetime.now)

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)

    def to_dict(self):
        return {
            'id': self.id,
            'username': self.username,
            'is_admin': self.is_admin,
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S')
        }


class Account(db.Model):
    """游戏账号"""
    __tablename__ = 'accounts'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    name = db.Column(db.String(100), nullable=False, unique=True, comment='账号名称/备注')
    created_at = db.Column(db.DateTime, default=datetime.now)

    dishes = db.relationship('Dish', backref='account', lazy='dynamic')
    sold_records = db.relationship('SoldRecord', backref='account', lazy='dynamic')

    def to_dict(self):
        return {
            'id': self.id,
            'name': self.name,
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S')
        }


class Dish(db.Model):
    """菜品库存"""
    __tablename__ = 'dishes'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    account_id = db.Column(db.Integer, db.ForeignKey('accounts.id'), nullable=False)
    name = db.Column(db.String(200), nullable=False, comment='菜品名称')
    quantity = db.Column(db.Integer, default=0, comment='当前库存数量')
    sort_order = db.Column(db.Integer, default=0, comment='排序权重，越大越靠前')
    updated_at = db.Column(db.DateTime, default=datetime.now, onupdate=datetime.now)

    __table_args__ = (
        db.UniqueConstraint('account_id', 'name', name='uq_account_dish'),
    )

    history = db.relationship('DishHistory', backref='dish', lazy='dynamic',
                              order_by='DishHistory.recorded_at.desc()')

    def to_dict(self):
        return {
            'id': self.id,
            'account_id': self.account_id,
            'name': self.name,
            'quantity': self.quantity,
            'sort_order': self.sort_order,
            'updated_at': self.updated_at.strftime('%Y-%m-%d %H:%M:%S') if self.updated_at else ''
        }


class DishHistory(db.Model):
    """菜品库存变动历史"""
    __tablename__ = 'dish_history'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    dish_id = db.Column(db.Integer, db.ForeignKey('dishes.id'), nullable=False)
    old_quantity = db.Column(db.Integer, comment='变动前数量')
    new_quantity = db.Column(db.Integer, comment='变动后数量')
    change = db.Column(db.Integer, comment='变动量(正数为增加，负数为减少)')
    source = db.Column(db.String(50), default='manual', comment='来源: manual/ocr/sold')
    recorded_at = db.Column(db.DateTime, default=datetime.now)

    def to_dict(self):
        return {
            'id': self.id,
            'dish_id': self.dish_id,
            'old_quantity': self.old_quantity,
            'new_quantity': self.new_quantity,
            'change': self.change,
            'source': self.source,
            'recorded_at': self.recorded_at.strftime('%Y-%m-%d %H:%M:%S')
        }


class SoldRecord(db.Model):
    """卖出记录"""
    __tablename__ = 'sold_records'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    account_id = db.Column(db.Integer, db.ForeignKey('accounts.id'), nullable=False)
    dish_name = db.Column(db.String(200), nullable=False, comment='菜品名称')
    quantity = db.Column(db.Integer, nullable=False, comment='卖出数量')
    sold_at = db.Column(db.Date, default=date.today, comment='卖出日期')
    created_at = db.Column(db.DateTime, default=datetime.now)

    def to_dict(self):
        return {
            'id': self.id,
            'account_id': self.account_id,
            'dish_name': self.dish_name,
            'quantity': self.quantity,
            'sold_at': self.sold_at.strftime('%Y-%m-%d'),
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S')
        }


class CookingRecord(db.Model):
    """做菜记录（用于统计每日/每周/每月做菜量）"""
    __tablename__ = 'cooking_records'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    account_id = db.Column(db.Integer, db.ForeignKey('accounts.id'), nullable=False)
    dish_name = db.Column(db.String(200), nullable=False, comment='菜品名称')
    quantity = db.Column(db.Integer, nullable=False, comment='做菜数量')
    cooked_at = db.Column(db.Date, default=date.today, comment='做菜日期')
    created_at = db.Column(db.DateTime, default=datetime.now)

    def to_dict(self):
        return {
            'id': self.id,
            'account_id': self.account_id,
            'dish_name': self.dish_name,
            'quantity': self.quantity,
            'cooked_at': self.cooked_at.strftime('%Y-%m-%d'),
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S')
        }


class Order(db.Model):
    """订单"""
    __tablename__ = 'orders'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    customer_name = db.Column(db.String(200), nullable=False, comment='客户名称')
    payment_type = db.Column(db.String(20), default='gold', comment='支付类型: gold/cash')
    status = db.Column(db.String(20), default='queued', comment='订单状态: queued/in_progress/completed')
    note = db.Column(db.Text, default='', comment='备注')
    sort_order = db.Column(db.Integer, default=0, comment='排序权重')
    created_at = db.Column(db.DateTime, default=datetime.now)
    completed_at = db.Column(db.DateTime, nullable=True, comment='完成时间')

    items = db.relationship('OrderItem', backref='order', lazy='joined',
                            order_by='OrderItem.id', cascade='all, delete-orphan')

    def to_dict(self):
        items_data = [item.to_dict() for item in self.items]
        total_qty = sum(i['quantity'] for i in items_data)
        total_delivered = sum(i['delivered_qty'] for i in items_data)
        progress = round(total_delivered / total_qty * 100, 1) if total_qty > 0 else 0
        return {
            'id': self.id,
            'customer_name': self.customer_name,
            'payment_type': self.payment_type,
            'status': self.status,
            'note': self.note,
            'sort_order': self.sort_order,
            'items': items_data,
            'total_quantity': total_qty,
            'total_delivered': total_delivered,
            'progress': progress,
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S'),
            'completed_at': self.completed_at.strftime('%Y-%m-%d %H:%M:%S') if self.completed_at else None
        }


class OrderItem(db.Model):
    """订单子项（菜品）"""
    __tablename__ = 'order_items'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    order_id = db.Column(db.Integer, db.ForeignKey('orders.id'), nullable=False)
    dish_name = db.Column(db.String(200), nullable=False, comment='菜品名称')
    quantity = db.Column(db.Integer, nullable=False, comment='菜品数量')
    delivered_qty = db.Column(db.Integer, default=0, comment='已交付数量')

    def to_dict(self):
        progress = round(self.delivered_qty / self.quantity * 100, 1) if self.quantity > 0 else 0
        return {
            'id': self.id,
            'order_id': self.order_id,
            'dish_name': self.dish_name,
            'quantity': self.quantity,
            'delivered_qty': self.delivered_qty,
            'progress': progress
        }
