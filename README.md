# 🍳 做菜游戏 - 库存统计系统

一个用于统计做菜游戏菜品库存的 Web 应用，支持多账号管理、OCR 截图识别、做菜/卖出记录等功能。

## 功能特性

- **多账号管理** - 支持同时管理多个游戏账号的库存
- **菜品库存管理** - 手动添加、编辑、删除菜品及数量
- **OCR 识别** - 上传游戏截图，自动识别菜品名称和数量
- **做菜记录** - 记录每日做菜量，自动增加库存
- **卖出记录** - 记录卖出量，自动扣减库存（支持撤销）
- **统计分析** - 每日/每周/每月做菜量统计，30天趋势图
- **数据概览** - 所有账号汇总，一目了然

## 快速开始

### 1. 安装依赖

```bash
pip install -r requirements.txt
```

### 2. 安装 Tesseract OCR（用于截图识别）

**Windows:**
1. 下载安装 Tesseract: https://github.com/UB-Mannheim/tesseract/wiki
2. 安装时勾选 "Chinese (Simplified)" 语言包
3. 如果 Tesseract 不在 PATH 中，编辑 `ocr_handler.py` 取消注释并修改路径：
   ```python
   pytesseract.pytesseract.tesseract_cmd = r'C:\Program Files\Tesseract-OCR\tesseract.exe'
   ```

**macOS:**
```bash
brew install tesseract tesseract-lang
```

**Linux:**
```bash
sudo apt install tesseract-ocr tesseract-ocr-chi-sim
```

### 3. 配置数据库

编辑 `config.py`，修改数据库连接信息：

```python
SQLALCHEMY_DATABASE_URI = 'mysql+pymysql://用户名:密码@wf.dr2am.net:3306/cooking_tracker?charset=utf8mb4'
```

### 4. 初始化数据库

```bash
python init_db.py
```

### 5. 启动服务

```bash
python app.py
```

访问 http://localhost:5000 即可使用。

## 使用说明

### 添加账号
1. 在左侧边栏输入账号名称，点击"添加"
2. 点击账号名切换当前操作的账号

### 管理库存
1. 进入「库存管理」页面
2. 输入菜品名称和数量，点击"添加/更新"
3. 支持搜索筛选

### OCR 识别
1. 进入「OCR 识别」页面
2. 上传游戏截图（支持拖拽）
3. 等待识别完成，检查结果
4. 可编辑识别结果，确认后导入

### 记录做菜/卖出
1. 进入对应页面
2. 填写菜品名称、数量、日期
3. 做菜记录会自动增加库存
4. 卖出记录会自动扣减库存
5. 卖出记录支持撤销（库存自动恢复）

### 查看统计
1. 「数据概览」- 所有账号汇总
2. 「统计分析」- 当前账号的详细统计和30天趋势

## 技术栈

- **后端**: Python Flask + SQLAlchemy
- **数据库**: MySQL
- **OCR**: Tesseract + Pillow
- **前端**: 原生 HTML/CSS/JavaScript

## 目录结构

```
cooking-tracker/
├── app.py              # Flask 主应用
├── config.py           # 配置文件
├── models.py           # 数据库模型
├── ocr_handler.py      # OCR 处理模块
├── init_db.py          # 数据库初始化脚本
├── requirements.txt    # Python 依赖
├── templates/
│   └── index.html      # 主页面模板
└── static/
    ├── css/
    │   └── style.css   # 样式文件
    ├── js/
    │   └── app.js      # 前端逻辑
    └── uploads/        # 上传的截图存储
```
