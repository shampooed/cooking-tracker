# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

做菜游戏 - 库存统计系统。一个中文 Flask 单页应用，管理多个游戏账号的菜品库存，记录做菜/卖出操作，支持 OCR 截图识别，并处理客户订单功能。

## 技术栈

- **后端：** Python 3.12 / Flask 3.1.1（单文件架构，所有路由在 `cooking-tracker/app.py`）
- **数据库：** MySQL，通过 Flask-SQLAlchemy + PyMySQL 驱动
- **OCR：** Tesseract（pytesseract）+ Pillow 图像预处理 — Windows 路径硬编码为 `C:\Program Files\Tesseract-OCR\tesseract.exe`
- **前端：** 原生 JS/HTML/CSS 单页应用，基于 hash 路由（无框架）

## 常用命令

```bash
# 环境搭建（在 cooking-tracker/ 目录下）
pip install -r requirements.txt
python init_db.py              # 创建数据库和表
python create_admin.py         # 创建管理员用户

# 启动
python app.py                  # Flask 开发服务器，监听 0.0.0.0:5000

# 数据库迁移（手动执行）
python migrate.py              # dishes 表添加 sort_order 字段
python migrate_orders.py       # 创建 orders 表
python migrate_orders_v2.py    # 重建 orders 和 order_items 表
```

项目没有配置测试套件、代码检查工具或构建系统。

## 架构

### 后端（`cooking-tracker/`）

- `app.py` — 所有 Flask 路由（页面 + REST API）集中在一个约 1340 行的文件中。文件末尾包含内联的数据库迁移逻辑。
- `models.py` — SQLAlchemy 模型：User、Account、Dish、DishHistory、SoldRecord、CookingRecord、Order、OrderItem
- `config.py` — Flask 密钥、MySQL 连接、上传配置
- `ocr_handler.py` — 截图 OCR 识别（中英文），含 Pillow 预处理
- `migrate*.py` — 独立的迁移脚本（无迁移框架管理）

### 前端（`cooking-tracker/static/`）

- `js/app.js`（约 1878 行）— 单页应用，包含 10 个面板（首页、数据概览、菜品库存、订单统计、账号管理、库存管理、文本导入、菜品管理、操作日志、订单管理）
- `css/style.css`（约 1701 行）— 赛博朋克/霓虹主题，使用 CSS 自定义属性、发光效果、扫描线叠加
- `templates/index.html` — 单页 HTML 模板

### 关键模式

- **认证：** Flask `session['user_id']` + `@login_required` 装饰器。部分端点（数据概览、订单统计）公开访问。
- **API：** RESTful JSON 接口。前端 `api()` 封装函数统一处理 fetch、JSON 解析和 401 检测。
- **状态管理：** 全局 JS 变量（无状态库）。基于 hash 的 SPA 路由，通过 `PANEL_ROUTES` 映射。
- **库存追踪：** 每次做菜/卖出操作都会创建 `DishHistory` 审计记录。支持通过 `/api/logs/undo` 批量撤销。
- **分页：** 自定义 `ScrollLoader` 类实现无限滚动。
- **拖拽排序：** 原生 HTML5 拖拽 API，用于菜品和订单排序。

## 重要注意事项

- 界面、注释和文档全部为中文
- 数据库结构变更通过手动 SQL 迁移脚本实现（无 Alembic）
- `app.py` 底部包含内联迁移逻辑（ALTER TABLE），修改文件末尾时需谨慎
- OCR 处理器硬编码了 Windows 版 Tesseract 路径，其他操作系统需要修改
