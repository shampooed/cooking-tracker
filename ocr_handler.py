import re
import os
import json
import base64
import requests
import pytesseract
from PIL import Image, ImageEnhance, ImageFilter, ImageOps
from collections import defaultdict
from difflib import SequenceMatcher
from config import Config


# ==================== MiMo API 配置 ====================

MIMO_API_BASE = Config.MIMO_API_BASE
MIMO_API_KEY = Config.MIMO_API_KEY
MIMO_MODEL = Config.MIMO_MODEL

# Tesseract 配置（备用）
pytesseract.pytesseract.tesseract_cmd = r'C:\Program Files\Tesseract-OCR\tesseract.exe'


# ==================== 图片压缩 ====================

def _compress_image(image_path: str, max_side: int = 2048, quality: int = 85) -> str:
    """
    压缩图片后返回临时文件路径。
    手机截图通常 3000x6000+，压缩到 1280 宽可大幅减小 base64 体积。
    """
    img = Image.open(image_path)
    w, h = img.size

    # 如果已经够小就不压缩
    if max(w, h) <= max_side:
        return image_path

    # 等比缩放
    if w >= h:
        new_w = max_side
        new_h = int(h * max_side / w)
    else:
        new_h = max_side
        new_w = int(w * max_side / h)

    img = img.resize((new_w, new_h), Image.LANCZOS)

    # 转为 JPEG 压缩
    if img.mode in ('RGBA', 'P'):
        img = img.convert('RGB')

    compressed_path = image_path + '.tmp.jpg'
    img.save(compressed_path, 'JPEG', quality=quality, optimize=True)
    return compressed_path


def _cleanup_temp(path: str, original: str):
    """清理临时压缩文件"""
    if path != original and os.path.exists(path):
        os.remove(path)


# ==================== MiMo API 调用 ====================

def _image_to_base64_url(image_path: str) -> str:
    """将图片转为 data URL 格式"""
    with open(image_path, 'rb') as f:
        b64 = base64.b64encode(f.read()).decode('utf-8')
    return f'data:image/jpeg;base64,{b64}'


def call_mimo_vision(image_path: str, prompt: str) -> str:
    """
    调用 MiMo 视觉模型识别图片内容。
    返回模型的文本响应。
    """
    url = f'{MIMO_API_BASE}/chat/completions'
    headers = {
        'Authorization': f'Bearer {MIMO_API_KEY}',
        'Content-Type': 'application/json',
    }

    # 压缩图片再编码，大幅减少传输时间
    compressed = _compress_image(image_path)
    try:
        image_url = _image_to_base64_url(compressed)
    finally:
        _cleanup_temp(compressed, image_path)

    payload = {
        'model': MIMO_MODEL,
        'messages': [
            {
                'role': 'user',
                'content': [
                    {
                        'type': 'image_url',
                        'image_url': {'url': image_url}
                    },
                    {
                        'type': 'text',
                        'text': prompt
                    }
                ]
            }
        ],
        'max_tokens': 2048,
        'temperature': 0.1,
    }

    resp = requests.post(url, headers=headers, json=payload, timeout=180)
    resp.raise_for_status()
    data = resp.json()

    return data['choices'][0]['message']['content']


def extract_dishes_with_mimo(image_path: str) -> list[dict]:
    """
    用 MiMo 视觉模型从游戏仓库截图中识别菜品名称和数量。

    返回: [{'name': '菜品名', 'quantity': 123}, ...]
    """
    prompt = """请逐个格子识别这张游戏仓库截图中的菜品。

每个格子有一道菜，布局如下：
- 顶部（红色横幅）：菜品名称
- 底部：数量，格式为 "x数字"（如 x1234）

请严格按以下 JSON 格式返回，只返回 JSON 数组，不要有任何其他文字：
[{"name":"红烧肉","quantity":12},{"name":"糖醋排骨","quantity":456}]

关键要求：
1. 数量必须是你在截图中实际看到的数字，不要猜测、不要推断、不要编造
2. 如果看不清某个格子的数量，填 0
3. 如果某个格子是空的（没有菜品），不要包含在结果中
4. 菜品名称以截图中显示的为准，不要修改"""

    try:
        response_text = call_mimo_vision(image_path, prompt)
        dishes = _parse_mimo_response(response_text)
        return dishes
    except Exception as e:
        print(f'MiMo API 调用失败: {e}')
        # 回退到本地 Tesseract OCR
        return extract_dishes_with_tesseract(image_path)


def _parse_mimo_response(text: str) -> list[dict]:
    """解析 MiMo 模型返回的文本，提取菜品列表"""
    # 尝试直接解析 JSON
    text = text.strip()

    # 移除可能的 markdown 代码块标记
    if text.startswith('```'):
        # 移除 ```json 和 ```
        text = re.sub(r'^```(?:json)?\s*\n?', '', text)
        text = re.sub(r'\n?```\s*$', '', text)
        text = text.strip()

    try:
        data = json.loads(text)
        if isinstance(data, list):
            return _validate_dishes(data)
    except json.JSONDecodeError:
        pass

    # 尝试从文本中提取 JSON 数组
    json_match = re.search(r'\[[\s\S]*\]', text)
    if json_match:
        try:
            data = json.loads(json_match.group())
            if isinstance(data, list):
                return _validate_dishes(data)
        except json.JSONDecodeError:
            pass

    # 尝试逐行解析 "菜品名: 数量" 或 "菜品名 x数量" 格式
    dishes = []
    for line in text.split('\n'):
        line = line.strip()
        if not line:
            continue

        # 匹配各种格式
        patterns = [
            re.compile(r'["\']?([^"\'\':]+?)["\']?\s*[:：]\s*(\d+)'),
            re.compile(r'["\']?([^"\'\'xX×]+?)["\']?\s*[xX×]\s*(\d+)'),
            re.compile(r'["\']?([^"\'\'\s]+?)["\']?\s+(\d+)'),
        ]

        for pat in patterns:
            m = pat.search(line)
            if m:
                name = m.group(1).strip().strip('"\'')
                qty = int(m.group(2))
                if name and qty > 0:
                    dishes.append({'name': name, 'quantity': qty})
                break

    return dishes


def _validate_dishes(dishes: list) -> list[dict]:
    """验证并清理菜品列表"""
    result = []
    for item in dishes:
        if not isinstance(item, dict):
            continue
        name = item.get('name', '').strip()
        qty = item.get('quantity', 0)

        # 确保数量是整数
        if isinstance(qty, str):
            qty_match = re.search(r'\d+', qty)
            qty = int(qty_match.group()) if qty_match else 0

        if name and isinstance(qty, int) and qty >= 0:
            result.append({'name': name, 'quantity': qty})
    return result


# ==================== 本地 Tesseract OCR（备用） ====================

def split_image_to_cells(image_path: str, cols: int = 5, rows: int = 2,
                          padding_ratio: float = 0.03) -> list[dict]:
    """将仓库截图按网格切成单个格子。"""
    img = Image.open(image_path)
    img_w, img_h = img.size
    cell_w = img_w / cols
    cell_h = img_h / rows

    cells = []
    for r in range(rows):
        for c in range(cols):
            pad_x = cell_w * padding_ratio
            pad_y = cell_h * padding_ratio
            x1 = int(c * cell_w + pad_x)
            y1 = int(r * cell_h + pad_y)
            x2 = int((c + 1) * cell_w - pad_x)
            y2 = int((r + 1) * cell_h - pad_y)
            cell_img = img.crop((x1, y1, x2, y2))
            cells.append({
                'image': cell_img,
                'index': r * cols + c,
                'row': r,
                'col': c
            })
    return cells


def preprocess_cell(cell_img: Image.Image) -> Image.Image:
    """对单个格子图片进行预处理（Tesseract 用）"""
    w, h = cell_img.size
    cell_img = cell_img.resize((w * 2, h * 2), Image.LANCZOS)
    gray = cell_img.convert('L')
    enhancer = ImageEnhance.Contrast(gray)
    gray = enhancer.enhance(2.0)
    gray = gray.filter(ImageFilter.SHARPEN)
    bg = gray.filter(ImageFilter.GaussianBlur(radius=15))
    pixels = gray.load()
    bg_pixels = bg.load()
    w, h = gray.size
    for y in range(h):
        for x in range(w):
            if pixels[x, y] < bg_pixels[x, y] - 30:
                pixels[x, y] = 0
            else:
                pixels[x, y] = 255
    return gray


def _ocr_multi_psm(img: Image.Image, lang: str, psm_modes: list[int] = None) -> str:
    """用多种 PSM 模式做 OCR，返回最长结果"""
    if psm_modes is None:
        psm_modes = [7, 6, 13]
    results = []
    for psm in psm_modes:
        try:
            config = f'--psm {psm} --oem 3'
            text = pytesseract.image_to_string(img, lang=lang, config=config).strip()
            if text:
                results.append(text)
        except Exception:
            continue
    return max(results, key=len) if results else ''


def _upscale(img: Image.Image, factor: int = 3) -> Image.Image:
    w, h = img.size
    return img.resize((w * factor, h * factor), Image.LANCZOS)


def extract_dishes_with_tesseract(image_path: str, cols: int = 5, rows: int = 2) -> list[dict]:
    """本地 Tesseract OCR 备用方案"""
    try:
        cells = split_image_to_cells(image_path, cols=cols, rows=rows)
    except Exception:
        return []

    dishes = []
    seen = defaultdict(int)

    for cell in cells:
        cell_img = cell['image']
        cw, ch = cell_img.size
        name_h = max(1, int(ch * 0.25))
        name_region = cell_img.crop((0, 0, cw, name_h))
        qty_y = max(0, int(ch * 0.80))
        qty_region = cell_img.crop((0, qty_y, cw, ch))

        # 简单预处理 + OCR
        name_processed = _upscale(name_region.convert('L'), 3)
        qty_processed = _upscale(qty_region.convert('L'), 3)

        try:
            available = pytesseract.get_languages()
            lang = 'chi_sim+eng' if 'chi_sim' in available else 'eng'
        except Exception:
            lang = 'eng'

        name_text = _ocr_multi_psm(name_processed, lang, [7, 13, 6])
        qty_text = _ocr_multi_psm(qty_processed, 'eng', [7, 13])

        # 解析名称
        name = name_text.strip()
        name = re.sub(r'^[\s\d\-—·.。★☆●○◆◇■□▲△♦♣♠♥♡\'\"「」『』【】<>]+', '', name)
        name = re.sub(r'[\s\-—·.。\'\"「」『』【】<>]+$', '', name)
        name = name.strip()

        # 解析数量
        quantity = 0
        if qty_text:
            m = re.search(r'[xX×]\s*(\d+)', qty_text)
            if m:
                quantity = int(m.group(1))
            else:
                m = re.search(r'(\d+)', qty_text)
                if m:
                    quantity = int(m.group(1))

        if name and len(name) >= 1:
            if quantity > 0:
                seen[name] += quantity
            else:
                dishes.append({'name': name, 'quantity': 0})

    for name, qty in seen.items():
        dishes.append({'name': name, 'quantity': qty})

    return dishes


# ==================== 模糊匹配 ====================

def fuzzy_match_dish(ocr_name: str, known_dishes: list[str], threshold: float = 0.6) -> str | None:
    """用已有的菜品列表纠正 OCR 错误"""
    if not ocr_name or not known_dishes:
        return None

    ocr_name = ocr_name.strip()
    best_match = None
    best_score = 0

    for dish in known_dishes:
        dish = dish.strip()
        if not dish:
            continue

        if ocr_name in dish or dish in ocr_name:
            score = min(len(ocr_name), len(dish)) / max(len(ocr_name), len(dish))
            if score > best_score:
                best_score = score
                best_match = dish

        ratio = SequenceMatcher(None, ocr_name, dish).ratio()
        if ratio > best_score:
            best_score = ratio
            best_match = dish

        ocr_chars = set(ocr_name)
        dish_chars = set(dish)
        common = len(ocr_chars & dish_chars)
        total = max(len(ocr_chars), len(dish_chars))
        if total > 0:
            char_ratio = common / total
            if char_ratio > 0.6 and char_ratio > best_score:
                best_score = char_ratio
                best_match = dish

    if best_score >= threshold:
        return best_match
    return None


# ==================== 主入口 ====================

def extract_dishes_from_image(image_path: str, cols: int = 5, rows: int = 2,
                               known_dishes: list[str] = None) -> list[dict]:
    """
    从仓库截图中识别菜品名称和数量。

    优先使用 MiMo 视觉模型 API，失败时回退到本地 Tesseract OCR。

    参数:
        image_path: 图片路径
        cols: 列数（仅 Tesseract 备用方案使用）
        rows: 行数（仅 Tesseract 备用方案使用）
        known_dishes: 已有的菜品名称列表，用于模糊匹配纠正

    返回: [{'name': '菜品名', 'quantity': 123}, ...]
    """
    # 优先使用 MiMo API
    dishes = extract_dishes_with_mimo(image_path)

    # 模糊匹配纠正
    if known_dishes:
        for d in dishes:
            matched = fuzzy_match_dish(d['name'], known_dishes, threshold=0.5)
            if matched:
                d['name'] = matched

    return dishes
