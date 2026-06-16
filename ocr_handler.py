import re
import os
import pytesseract
from PIL import Image, ImageEnhance, ImageFilter
from collections import defaultdict


# Tesseract 配置
pytesseract.pytesseract.tesseract_cmd = r'C:\Program Files\Tesseract-OCR\tesseract.exe'


# ==================== 图片预处理 ====================

def preprocess_cell(cell_img: Image.Image) -> Image.Image:
    """
    对单个格子图片进行预处理，提高 OCR 识别率。
    游戏截图通常有背景色、图标等干扰，需要增强文字对比度。
    """
    # 放大2倍，小字识别更准
    w, h = cell_img.size
    cell_img = cell_img.resize((w * 2, h * 2), Image.LANCZOS)

    # 转灰度
    gray = cell_img.convert('L')

    # 增强对比度
    enhancer = ImageEnhance.Contrast(gray)
    gray = enhancer.enhance(2.0)

    # 锐化
    gray = gray.filter(ImageFilter.SHARPEN)

    # 自适应二值化：用局部平均值作为阈值
    # 先做模糊取背景
    bg = gray.filter(ImageFilter.GaussianBlur(radius=15))
    pixels = gray.load()
    bg_pixels = bg.load()
    w, h = gray.size
    for y in range(h):
        for x in range(w):
            # 当前像素比背景暗很多 -> 文字
            if pixels[x, y] < bg_pixels[x, y] - 30:
                pixels[x, y] = 0
            else:
                pixels[x, y] = 255

    return gray


# ==================== 图片切格子 ====================

def split_image_to_cells(image_path: str, cols: int = 2, rows: int = 5,
                          padding_ratio: float = 0.05) -> list[dict]:
    """
    将仓库截图按网格切成单个格子。

    参数:
        image_path: 图片路径
        cols: 列数（默认2列）
        rows: 行数（默认5行，2x5=10格）
        padding_ratio: 格子内边距裁剪比例（去掉边框/间距干扰）

    返回: [{'image': PIL.Image, 'index': int, 'row': int, 'col': int}, ...]
    """
    img = Image.open(image_path)
    img_w, img_h = img.size

    cell_w = img_w / cols
    cell_h = img_h / rows

    cells = []
    for r in range(rows):
        for c in range(cols):
            # 计算格子区域（带内边距裁剪，去掉格子间的间距）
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


# ==================== 单格 OCR ====================

def _get_langs() -> str:
    """获取可用的 OCR 语言，优先中文+英文，回退到纯英文"""
    try:
        available = pytesseract.get_languages()
        if 'chi_sim' in available:
            return 'chi_sim+eng'
    except Exception:
        pass
    return 'eng'


def ocr_single_cell(cell_img: Image.Image) -> str:
    """
    对单个格子图片做 OCR，返回原始文本。
    使用 --psm 7（单行文本）模式，适合识别单个格子内的文字。
    """
    processed = preprocess_cell(cell_img)
    langs = _get_langs()

    # 尝试多种 psm 模式，取最好的结果
    results = []
    for psm in [7, 6, 13]:
        try:
            config = f'--psm {psm} --oem 3'
            text = pytesseract.image_to_string(
                processed, lang=langs, config=config
            ).strip()
            if text:
                results.append(text)
        except Exception:
            continue

    # 返回最长的结果（通常更完整）
    if results:
        return max(results, key=len)
    return ''


def parse_cell_text(text: str) -> tuple[str | None, int | None]:
    """
    从单个格子的 OCR 文本中提取菜品名称和数量。

    游戏仓库格子常见的文字布局：
    - 菜品名在上方，数量在下方
    - 或者 "菜品名\nx123"
    - 或者 "菜品名 123"
    - 或者 "菜品名\n123"

    返回: (菜品名称, 数量) 或 (None, None)
    """
    if not text:
        return None, None

    # 清理文本
    text = text.strip()

    # 去掉常见干扰字符
    text = re.sub(r'[|\\/_\[\]{}()（）【】]', ' ', text)

    # 按行分割
    lines = [l.strip() for l in text.split('\n') if l.strip()]

    if not lines:
        return None, None

    name = None
    quantity = None

    # 策略1: 整行匹配 "名称 x数量" / "名称：数量" / "名称 数量"
    full_text = ' '.join(lines)

    # 去掉前缀干扰（如等级、品质标记）
    full_text = re.sub(r'^[★☆●○◆◇■□▲△♦♣♠♥♡]+\s*', '', full_text)

    qty_patterns = [
        re.compile(r'^(.+?)\s*[xX×]\s*(\d+)\s*$'),
        re.compile(r'^(.+?)\s*[:：]\s*(\d+)\s*$'),
        re.compile(r'^(.+?)\s+(\d+)\s*$'),
        re.compile(r'^(\d+)\s+(.+?)\s*$'),
    ]

    for i, pat in enumerate(qty_patterns):
        m = pat.match(full_text)
        if m:
            if i == 3:  # 数字在前
                quantity = int(m.group(1))
                name = m.group(2).strip()
            else:
                name = m.group(1).strip()
                quantity = int(m.group(2))
            break

    # 策略2: 如果整行没匹配到，尝试从多行中分别提取名称和数量
    if name is None or quantity is None:
        # 最后一行可能是数字（数量）
        last_line = lines[-1]
        num_match = re.search(r'(\d+)', last_line)
        if num_match:
            quantity = int(num_match.group(1))
            # 剩下的行合并为名称
            name_lines = lines[:-1]
            if not name_lines:
                # 数字和名称可能在同一行
                name_part = last_line[:num_match.start()].strip()
                if name_part:
                    name_lines = [name_part]
            if name_lines:
                name = ' '.join(name_lines)
        elif len(lines) >= 2:
            # 多行：第一行名称，后面找数字
            name = lines[0]
            for line in lines[1:]:
                num_match = re.search(r'(\d+)', line)
                if num_match:
                    quantity = int(num_match.group(1))
                    break
        else:
            # 单行，没有明显数字，整行当作名称
            name = lines[0]

    # 清理名称
    if name:
        # 去掉前后缀干扰符号
        name = re.sub(r'^[\s\d\-—·.。]+', '', name)
        name = re.sub(r'[\s\-—·.。]+$', '', name)
        name = name.strip()

    # 验证
    if name and len(name) >= 1 and quantity is not None and quantity > 0:
        return name, quantity

    # 如果只识别出了名称（没有数量），也返回，让用户手动填
    if name and len(name) >= 2 and quantity is None:
        return name, 0

    return None, None


# ==================== 主入口 ====================

def extract_dishes_from_image(image_path: str, cols: int = 2, rows: int = 5) -> list[dict]:
    """
    从仓库截图中识别菜品名称和数量。

    处理流程：
    1. 将截图按 cols列xrows行 切成格子
    2. 对每个格子做预处理（增强对比度、二值化）
    3. 逐个格子 OCR 识别
    4. 从每个格子文本中提取菜品名和数量

    返回: [{'name': '菜品名', 'quantity': 123}, ...]
    """
    try:
        cells = split_image_to_cells(image_path, cols=cols, rows=rows)
    except Exception as e:
        return []

    dishes = []
    seen = defaultdict(int)

    for cell in cells:
        text = ocr_single_cell(cell['image'])
        name, quantity = parse_cell_text(text)

        if name:
            # 同名菜品累加（多个格子可能有相同菜品）
            if quantity > 0:
                seen[name] += quantity
            else:
                # 数量为0表示没识别出来，保留让用户手动填
                dishes.append({'name': name, 'quantity': 0, '_cell': cell['index']})

    # 合并有数量的
    for name, qty in seen.items():
        dishes.append({'name': name, 'quantity': qty})

    # 去掉 _cell 标记
    for d in dishes:
        d.pop('_cell', None)

    return dishes


# ==================== 调试工具 ====================

def debug_ocr(image_path: str, output_dir: str = None) -> list[dict]:
    """
    调试模式：切分图片并保存每个格子的预处理结果，方便排查问题。
    """
    if output_dir is None:
        output_dir = os.path.join(os.path.dirname(image_path), 'debug_cells')
    os.makedirs(output_dir, exist_ok=True)

    cells = split_image_to_cells(image_path, cols=2, rows=5)
    results = []

    for cell in cells:
        idx = cell['index']
        raw_text = ocr_single_cell(cell['image'])

        # 保存原始格子图
        cell['image'].save(os.path.join(output_dir, f'cell_{idx}_raw.png'))

        # 保存预处理后的图
        processed = preprocess_cell(cell['image'])
        processed.save(os.path.join(output_dir, f'cell_{idx}_processed.png'))

        name, quantity = parse_cell_text(raw_text)

        results.append({
            'cell': idx,
            'raw_text': raw_text,
            'name': name,
            'quantity': quantity
        })

        # 保存识别文本
        with open(os.path.join(output_dir, f'cell_{idx}_text.txt'), 'w', encoding='utf-8') as f:
            f.write(f"Raw OCR:\n{raw_text}\n\nParsed: name={name}, quantity={quantity}\n")

    return results
