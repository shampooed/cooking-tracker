"""
数据库初始化脚本
使用前请先修改 config.py 中的数据库连接信息（用户名、密码等）
"""

import pymysql
from config import Config


def create_database():
    """创建数据库（如果不存在）"""
    # 从 URI 中解析数据库名
    uri = Config.SQLALCHEMY_DATABASE_URI
    # mysql+pymysql://user:pass@host:port/dbname?charset=utf8mb4
    db_name = uri.split('/')[-1].split('?')[0]

    # 连接 MySQL 服务器（不指定数据库）
    base_uri = uri.split(db_name)[0].rstrip('/')
    parts = base_uri.replace('mysql+pymysql://', '').split('@')
    user_pass = parts[0].split(':')
    host_port = parts[1].split(':')

    user = user_pass[0]
    password = user_pass[1] if len(user_pass) > 1 else ''
    host = host_port[0]
    port = int(host_port[1]) if len(host_port) > 1 else 3306

    print(f"连接 MySQL: {host}:{port}")
    print(f"创建数据库: {db_name}")

    conn = pymysql.connect(
        host=host,
        port=port,
        user=user,
        password=password,
        charset='utf8mb4'
    )

    try:
        with conn.cursor() as cursor:
            cursor.execute(
                f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                f"CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            )
            print(f"数据库 `{db_name}` 创建成功！")
    finally:
        conn.close()


def init_tables():
    """创建所有表"""
    from app import app, db
    with app.app_context():
        db.create_all()
        print("所有表创建成功！")


if __name__ == '__main__':
    print("=" * 50)
    print("做菜游戏库存统计 - 数据库初始化")
    print("=" * 50)

    try:
        create_database()
        init_tables()
        print("\n初始化完成！运行 `python app.py` 启动服务。")
    except Exception as e:
        print(f"\n初始化失败: {e}")
        print("请检查 config.py 中的数据库连接配置。")
