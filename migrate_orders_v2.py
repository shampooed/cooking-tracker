"""重建 orders 和 order_items 表"""
from app import app, db
from models import Order, OrderItem

with app.app_context():
    # 删除旧表，重建
    OrderItem.__table__.drop(db.engine, checkfirst=True)
    Order.__table__.drop(db.engine, checkfirst=True)
    db.create_all()
    print("orders + order_items 表重建成功")
