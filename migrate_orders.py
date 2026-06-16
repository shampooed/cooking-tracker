"""创建 orders 表"""
from app import app, db
from models import Order

with app.app_context():
    db.create_all()
    print("orders 表创建成功")
