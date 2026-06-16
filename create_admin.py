"""创建管理员账号"""
from app import app, db
from models import User

with app.app_context():
    db.create_all()

    if User.query.filter_by(username='小只因').first():
        print("管理员账号「小只因」已存在")
    else:
        admin = User(username='小只因', is_admin=True)
        admin.set_password('miss2213318')
        db.session.add(admin)
        db.session.commit()
        print("管理员账号创建成功：小只因")
