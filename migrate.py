"""数据库迁移：给 dishes 表添加 sort_order 字段"""
import pymysql
from config import Config

uri = Config.SQLALCHEMY_DATABASE_URI
# mysql+pymysql://user:pass@host:port/db?charset=utf8mb4
db_name = uri.split('/')[-1].split('?')[0]
after_at = uri.split('@')[1]  # host:port/db?charset=...
host_port = after_at.split('/')[0]  # host:port
host, port = host_port.split(':')
port = int(port)
before_at = uri.split('@')[0].replace('mysql+pymysql://', '')
user = before_at.split(':')[0]
password = before_at.split(':')[1] if ':' in before_at else ''

conn = pymysql.connect(host=host, port=port, user=user, password=password, database=db_name, charset='utf8mb4')
try:
    with conn.cursor() as cur:
        # 检查字段是否已存在
        cur.execute("SHOW COLUMNS FROM dishes LIKE 'sort_order'")
        if cur.fetchone():
            print("sort_order 字段已存在，跳过")
        else:
            cur.execute("ALTER TABLE dishes ADD COLUMN sort_order INT DEFAULT 0 COMMENT '排序权重'")
            conn.commit()
            print("sort_order 字段添加成功")

        # 给已有数据按名称分配初始排序
        cur.execute("UPDATE dishes SET sort_order = id ORDER BY id DESC")
        conn.commit()
        print("已有数据排序初始化完成")
finally:
    conn.close()
