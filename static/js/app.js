// ==================== 全局状态 ====================
let currentAccountId = null;
let importDishes = [];
let currentUser = null;  // 当前登录用户

// ==================== 工具函数 ====================
async function api(url, options = {}) {
    const res = await fetch(url, {
        headers: {'Content-Type': 'application/json'},
        ...options,
        body: options.body ? JSON.stringify(options.body) : undefined
    });
    const data = await res.json();
    if (res.status === 401 && data.need_login) {
        showLoginModal();
        throw new Error('请先登录');
    }
    if (!res.ok) throw new Error(data.error || '请求失败');
    return data;
}

function debounce(fn, delay = 300) {
    let timer = null;
    return function (...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), delay);
    };
}

// ==================== 滚动加载管理器 ====================
class ScrollLoader {
    constructor(options = {}) {
        this.container = options.container; // 列表容器元素
        this.loadMore = options.loadMore; // 加载更多的回调函数
        this.perPage = options.perPage || 50;
        this.loading = false;
        this.hasMore = true;
        this.currentPage = 1;
        this._destroyed = false;

        // 创建加载提示元素
        this.loadingEl = document.createElement('div');
        this.loadingEl.className = 'scroll-loading';
        this.loadingEl.innerHTML = '<div class="loading-spinner"></div><span>加载中...</span>';
        this.loadingEl.style.display = 'none';

        this.endEl = document.createElement('div');
        this.endEl.className = 'scroll-end';
        this.endEl.textContent = '已加载全部数据';
        this.endEl.style.display = 'none';

        // 绑定滚动事件
        this._onScroll = this._onScroll.bind(this);
    }

    init() {
        if (this.container) {
            this.container.appendChild(this.loadingEl);
            this.container.appendChild(this.endEl);
            // 监听 .main-content 的滚动事件（实际滚动容器）
            const scrollTarget = document.querySelector('.main-content') || window;
            scrollTarget.addEventListener('scroll', this._onScroll, { passive: true });
        }
        return this;
    }

    _onScroll() {
        if (this.loading || !this.hasMore || this._destroyed) return;

        // 获取滚动容器（.main-content）
        const scrollTarget = document.querySelector('.main-content');
        if (!scrollTarget) return;

        const scrollTop = scrollTarget.scrollTop;
        const scrollHeight = scrollTarget.scrollHeight;
        const clientHeight = scrollTarget.clientHeight;

        // 当距离底部 200px 时触发加载
        if (scrollHeight - scrollTop - clientHeight < 200) {
            this.loadNextPage();
        }
    }

    async loadNextPage() {
        if (this.loading || !this.hasMore || this._destroyed) return;

        this.loading = true;
        this.loadingEl.style.display = 'flex';
        this.endEl.style.display = 'none';

        try {
            this.currentPage++;
            const result = await this.loadMore(this.currentPage, this.perPage);

            // 兼容 items 和 dishes 两种返回格式
            const items = result.items || result.dishes || result.records || [];
            if (items.length > 0) {
                // 检查是否还有更多数据
                if (this.currentPage >= result.pages) {
                    this.hasMore = false;
                    this.endEl.style.display = 'block';
                }
            } else {
                this.hasMore = false;
                this.endEl.style.display = 'block';
            }
        } catch (e) {
            console.error('加载失败:', e);
            this.currentPage--; // 回退页码
        } finally {
            this.loading = false;
            this.loadingEl.style.display = 'none';
        }
    }

    reset() {
        this.currentPage = 1;
        this.hasMore = true;
        this.loading = false;
        this.loadingEl.style.display = 'none';
        this.endEl.style.display = 'none';
    }

    destroy() {
        this._destroyed = true;
        const scrollTarget = document.querySelector('.main-content') || window;
        scrollTarget.removeEventListener('scroll', this._onScroll);
        if (this.loadingEl.parentNode) this.loadingEl.parentNode.removeChild(this.loadingEl);
        if (this.endEl.parentNode) this.endEl.parentNode.removeChild(this.endEl);
    }
}

function toast(message, type = 'success') {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.className = `toast show ${type}`;
    setTimeout(() => el.className = 'toast', 3000);
}

/** 订单数量格式化：数值本身就是万为单位，直接加"万"后缀 */
function fmtQty(val) {
    if (val === null || val === undefined) return '0万';
    if (val <= 0) return '0万';
    return val + '万';
}

/** 菜品数量格式化：数据库以个为单位，页面显示为多少万 */
function fmtDishQty(val) {
    if (val === null || val === undefined) return '0';
    if (val <= 0) return '0';
    // 大于等于10000时显示为万
    if (val >= 10000) {
        const wan = val / 10000;
        // 如果是整数万，不显示小数；否则保留1位小数
        return (wan % 1 === 0 ? wan : wan.toFixed(1)) + '万';
    }
    // 小于10000直接显示个数
    return val.toString();
}

/** 订单新增数量格式化：0显示-，正数带+号，万为单位 */
function fmtNew(val) {
    if (!val || val === 0) return '<span style="color:#444466">-</span>';
    return `<span style="color:var(--neon-pink)">+${fmtQty(val)}</span>`;
}

/** 菜品新增数量格式化：0显示-，正数带+号，以个为单位 */
function fmtDishNew(val) {
    if (!val || val === 0) return '<span style="color:#444466">-</span>';
    return `<span style="color:var(--neon-pink)">+${fmtDishQty(val)}</span>`;
}

// ==================== 路由 ====================
const PANEL_ROUTES = {
    'home': 'home',
    'dashboard': 'dashboard',
    'accounts': 'accounts',
    'inventory': 'inventory',
    'import': 'import',
    'image-import': 'image-import',
    'manage': 'manage',
    'logs': 'logs',
    'orders': 'orders',
    'order-stats': 'order-stats',
    'dish-stock': 'dish-stock'
};

function initRouter() {
    const hash = location.hash.slice(1);
    if (hash && PANEL_ROUTES[hash]) {
        showPanel(hash);
    } else {
        showPanel('home');
    }
}

// ==================== 手机端侧边栏 ====================
function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebarOverlay');
    sidebar.classList.toggle('sidebar-open');
    overlay.classList.toggle('overlay-show');
}

// ==================== 登录/登出 ====================
let pendingPanel = null;  // 登录后要跳转的页面

function showLoginModal() {
    document.getElementById('loginModal').style.display = 'flex';
    document.getElementById('loginModalUsername').value = '';
    document.getElementById('loginModalPassword').value = '';
    document.getElementById('loginModalError').textContent = '';
    document.getElementById('loginModalUsername').focus();
}

function hideLoginModal() {
    document.getElementById('loginModal').style.display = 'none';
}

// 根据登录状态控制菜单可见性
function updateMenuVisibility() {
    const authItems = document.querySelectorAll('.nav-auth');
    const footer = document.querySelector('.sidebar-footer');
    const loginBtn = document.getElementById('sidebarLoginBtn');
    const mobileLoginBtn = document.getElementById('mobileLoginBtn');
    if (currentUser) {
        authItems.forEach(el => el.classList.remove('nav-hidden'));
        if (footer) footer.style.display = '';
        if (loginBtn) loginBtn.style.display = 'none';
        if (mobileLoginBtn) mobileLoginBtn.style.display = 'none';
    } else {
        authItems.forEach(el => el.classList.add('nav-hidden'));
        if (footer) footer.style.display = 'none';
        if (loginBtn) loginBtn.style.display = '';
        if (mobileLoginBtn) mobileLoginBtn.style.display = '';
    }
    const userInfo = document.getElementById('userInfo');
    if (userInfo) {
        userInfo.textContent = currentUser ? `👤 ${currentUser.username}` : '';
    }
}

// 需要登录才能访问的面板
const PROTECTED_PANELS = ['accounts', 'inventory', 'import', 'image-import', 'manage', 'logs', 'orders'];

function toggleNavGroup(id) {
    document.getElementById(id).classList.toggle('open');
}

function showPanel(name) {
    // 未登录访问受保护页面 → 弹登录框
    if (!currentUser && PROTECTED_PANELS.includes(name)) {
        pendingPanel = name;
        showLoginModal();
        return;
    }

    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    const panel = document.getElementById(`panel-${name}`);
    const nav = document.querySelector(`[data-panel="${name}"]`);
    if (panel) panel.classList.add('active');
    if (nav) {
        nav.classList.add('active');
        // 子菜单项激活时自动展开父级
        const group = nav.closest('.nav-group');
        if (group) group.classList.add('open');
    }

    // 手机端自动收起侧边栏
    document.getElementById('sidebar').classList.remove('sidebar-open');
    document.getElementById('sidebarOverlay').classList.remove('overlay-show');

    if (PANEL_ROUTES[name]) history.replaceState(null, '', '#' + name);

    if (name === 'dashboard') loadDashboard();
    if (name === 'accounts') loadAccounts();
    if (name === 'inventory') {
        updateInventoryAccountSelect();
        if (currentAccountId) loadDishes();
    }
    if (name === 'import') updateImportAccountSelect();
    if (name === 'image-import') updateImageImportAccountSelect();
    if (name === 'manage') loadDishManage();
    if (name === 'logs') loadLogs();
    if (name === 'orders') loadOrders();
    if (name === 'order-stats') loadOrderStats();
    if (name === 'dish-stock') loadDishStock();
}

async function doLoginModal(e) {
    e.preventDefault();
    const username = document.getElementById('loginModalUsername').value.trim();
    const password = document.getElementById('loginModalPassword').value;
    const errEl = document.getElementById('loginModalError');
    errEl.textContent = '';

    if (!username || !password) { errEl.textContent = '请输入用户名和密码'; return; }

    try {
        const res = await fetch('/api/login', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({username, password})
        });
        const data = await res.json();
        if (!res.ok) { errEl.textContent = data.error || '登录失败'; return; }

        currentUser = data.user;
        hideLoginModal();
        updateMenuVisibility();
        loadAccounts();

        // 跳转到之前想访问的页面
        if (pendingPanel) {
            showPanel(pendingPanel);
            pendingPanel = null;
        }
        toast('登录成功');
    } catch (e) {
        errEl.textContent = '网络错误';
    }
}

async function doLogout() {
    try { await fetch('/api/logout', {method: 'POST'}); } catch(e) {}
    currentUser = null;
    updateMenuVisibility();
    showPanel('dashboard');
    toast('已退出登录');
}

// ==================== 初始化 ====================
document.addEventListener('DOMContentLoaded', async () => {
    // 检查登录状态
    try {
        const res = await fetch('/api/me');
        const data = await res.json();
        if (data.logged_in) currentUser = data.user;
    } catch (e) {}

    updateMenuVisibility();

    // 未登录默认进数据概览，已登录按 hash 路由
    if (currentUser) {
        loadAccounts().then(() => initRouter());
    } else {
        initRouter();
    }
});

// ==================== 账号管理 ====================
let accountsLoader = null;

async function loadAccounts() {
    try {
        const data = await api('/api/accounts');
        const accounts = data.items || data;
        renderAccounts(accounts, data.current_page > 1);
        updateImportAccountSelect();
        updateDishStockAccountFilter();
        updateCurrentAccountDisplay(accounts);
        if (accounts.length > 0 && !currentAccountId && data.current_page === 1) {
            currentAccountId = accounts[0].id;
            updateCurrentAccountDisplay(accounts);
        }

        // 初始化滚动加载
        if (data.current_page === 1) {
            if (accountsLoader) accountsLoader.destroy();
            accountsLoader = new ScrollLoader({
                container: document.getElementById('accountList'),
                loadMore: async (page, perPage) => {
                    const result = await api(`/api/accounts?page=${page}&per_page=${perPage}`);
                    renderAccounts(result.items, true);
                    return result;
                },
                perPage: 50
            }).init();
        }

        // 更新加载器状态
        if (accountsLoader) {
            accountsLoader.hasMore = data.current_page < data.pages;
            if (!accountsLoader.hasMore) {
                accountsLoader.endEl.style.display = 'block';
            }
        }
    } catch (e) {
        toast('加载账号失败: ' + e.message, 'error');
    }
}

function updateCurrentAccountDisplay(accounts) {
    const el = document.getElementById('currentAccountName');
    if (!el) return;
    if (!currentAccountId || !accounts) {
        el.textContent = '未选择';
        return;
    }
    const acc = accounts.find(a => a.id === currentAccountId);
    el.textContent = acc ? acc.name : '未选择';
}

function renderAccounts(accounts, append = false) {
    const container = document.getElementById('accountList');
    if (!container) return;

    if (accounts.length === 0 && !append) {
        container.innerHTML = '<div class="empty-state" style="padding:40px"><div class="icon">👤</div><p>暂无账号，请添加</p></div>';
        return;
    }

    const tableHtml = `
        <table>
            <thead>
                <tr><th>账号名称</th><th>创建时间</th><th>操作</th></tr>
            </thead>
            <tbody>
                ${accounts.map(a => `
                    <tr class="${a.id === currentAccountId ? 'row-active' : ''}" style="cursor:pointer" onclick="selectAccount(${a.id})">
                        <td>
                            <strong>${a.name}</strong>
                            ${a.id === currentAccountId ? '<span class="account-tag" style="margin-left:8px">当前</span>' : ''}
                        </td>
                        <td>${a.created_at}</td>
                        <td>
                            <button class="btn btn-sm btn-danger" onclick="event.stopPropagation();deleteAccount(${a.id},'${a.name}')">删除</button>
                        </td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;

    if (append) {
        // 追加到现有表格的tbody中
        const tbody = container.querySelector('tbody');
        if (tbody) {
            tbody.insertAdjacentHTML('beforeend', accounts.map(a => `
                <tr class="${a.id === currentAccountId ? 'row-active' : ''}" style="cursor:pointer" onclick="selectAccount(${a.id})">
                    <td>
                        <strong>${a.name}</strong>
                        ${a.id === currentAccountId ? '<span class="account-tag" style="margin-left:8px">当前</span>' : ''}
                    </td>
                    <td>${a.created_at}</td>
                    <td>
                        <button class="btn btn-sm btn-danger" onclick="event.stopPropagation();deleteAccount(${a.id},'${a.name}')">删除</button>
                    </td>
                </tr>
            `).join(''));
        }
    } else {
        container.innerHTML = tableHtml;
    }
}

async function addAccount() {
    const input = document.getElementById('newAccountName');
    const name = input.value.trim();
    if (!name) return toast('请输入账号名称', 'error');

    try {
        await api('/api/accounts', {method: 'POST', body: {name}});
        input.value = '';
        toast('账号添加成功');
        loadAccounts();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function deleteAccount(id, name) {
    if (!confirm(`确定删除账号「${name}」及其所有数据吗？`)) return;
    try {
        await api(`/api/accounts/${id}`, {method: 'DELETE'});
        if (currentAccountId === id) currentAccountId = null;
        toast('删除成功');
        loadAccounts();
    } catch (e) {
        toast(e.message, 'error');
    }
}

function selectAccount(id) {
    currentAccountId = id;
    loadAccounts();
    // 刷新当前面板
    const activePanel = document.querySelector('.panel.active');
    if (activePanel) {
        const panelName = activePanel.id.replace('panel-', '');
        showPanel(panelName);
    }
}

// ==================== 库存管理 ====================
let dishesLoader = null;

function updateInventoryAccountSelect() {
    const select = document.getElementById('inventoryAccountSelect');
    if (!select) return;
    api('/api/accounts').then(data => {
        const accounts = data.items || data;
        select.innerHTML = '<option value="">-- 请选择账号 --</option>' +
            accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');
        if (currentAccountId) select.value = currentAccountId;
    });
}

function switchInventoryAccount(accountId) {
    currentAccountId = accountId ? parseInt(accountId) : null;
    if (currentAccountId) {
        loadDishes();
    } else {
        document.getElementById('dishTable').innerHTML = '<div class="empty-state"><div class="icon">📦</div><p>请先选择账号</p></div>';
    }
}

async function loadDishes(search) {
    if (!currentAccountId) return;
    const keyword = search !== undefined ? search : (document.getElementById('dishSearch')?.value || '').trim();
    const searchParam = keyword ? `&search=${encodeURIComponent(keyword)}` : '';
    try {
        const data = await api(`/api/dishes/${currentAccountId}?page=1&per_page=50${searchParam}`);
        const dishes = data.items || data;
        renderDishes(dishes, false);

        // 初始化滚动加载
        if (dishesLoader) dishesLoader.destroy();
        dishesLoader = new ScrollLoader({
            container: document.getElementById('dishTable'),
            loadMore: async (page, perPage) => {
                const result = await api(`/api/dishes/${currentAccountId}?page=${page}&per_page=${perPage}${searchParam}`);
                renderDishes(result.items, true);
                return result;
            },
            perPage: 50
        }).init();

        // 更新加载器状态
        if (dishesLoader) {
            dishesLoader.hasMore = data.current_page < data.pages;
            if (!dishesLoader.hasMore) {
                dishesLoader.endEl.style.display = 'block';
            }
        }
    } catch (e) {
        toast('加载库存失败: ' + e.message, 'error');
    }
}

function buildDishRow(d) {
    return `
        <tr>
            <td>${d.name}</td>
            <td title="精确数量: ${d.quantity}"><strong>${fmtDishQty(d.quantity)}</strong></td>
            <td>${d.updated_at}</td>
            <td>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <input type="number" id="adjustQty${d.id}" placeholder="当前数量" min="0" value=""
                        style="width:80px;padding:4px 8px;border:1px solid var(--border);border-radius:2px;background:var(--bg);color:var(--text);font-size:12px">
                    <button class="btn btn-sm btn-primary" onclick="adjustDish(${d.id})">更新库存</button>
                    <button class="btn btn-sm btn-danger" onclick="deleteDish(${d.id})">删除</button>
                </div>
            </td>
        </tr>
    `;
}

function renderDishes(dishes, append = false) {
    const container = document.getElementById('dishTable');
    if (dishes.length === 0 && !append) {
        container.innerHTML = '<div class="empty-state"><div class="icon">📦</div><p>暂无菜品数据</p><p>可通过手动添加或文本导入</p></div>';
        return;
    }

    if (append) {
        const tbody = container.querySelector('tbody');
        if (tbody) {
            tbody.insertAdjacentHTML('beforeend', dishes.map(d => buildDishRow(d)).join(''));
        }
    } else {
        container.innerHTML = `
            <table>
                <thead>
                    <tr><th>菜品名称</th><th>库存数量</th><th>最后更新</th><th>操作</th></tr>
                </thead>
                <tbody>
                    ${dishes.map(d => buildDishRow(d)).join('')}
                </tbody>
            </table>
        `;
    }
}

async function addDish() {
    if (!currentAccountId) return toast('请先选择账号', 'error');
    const name = document.getElementById('dishNameInput').value.trim();
    const quantity = parseInt(document.getElementById('dishQtyInput').value) || 0;
    if (!name) return toast('请输入菜品名称', 'error');

    try {
        await api(`/api/dishes/${currentAccountId}`, {method: 'POST', body: {name, quantity}});
        document.getElementById('dishNameInput').value = '';
        document.getElementById('dishQtyInput').value = '';
        toast('菜品已添加/更新');
        loadDishes();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function deleteDish(dishId) {
    if (!confirm('确定删除该菜品？')) return;
    try {
        await api(`/api/dishes/${currentAccountId}/${dishId}`, {method: 'DELETE'});
        toast('删除成功');
        loadDishes();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function adjustDish(dishId) {
    const input = document.getElementById(`adjustQty${dishId}`);
    const newQty = parseInt(input.value);
    if (isNaN(newQty) || newQty < 0) {
        toast('请输入有效的库存数量', 'error');
        return;
    }
    try {
        await api(`/api/dishes/${currentAccountId}/${dishId}/adjust`, {
            method: 'POST', body: {quantity: newQty}
        });
        toast('库存已更新');
        input.value = '';
        loadDishes();
    } catch (e) {
        toast(e.message, 'error');
    }
}

const _debouncedLoadDishes = debounce(() => loadDishes());

function filterDishes() {
    _debouncedLoadDishes();
}

// ==================== 文本导入 ====================
function updateImportAccountSelect() {
    const select = document.getElementById('importAccountSelect');
    if (!select) return;
    api('/api/accounts').then(data => {
        const accounts = data.items || data;
        select.innerHTML = '<option value="">-- 请选择账号 --</option>' +
            accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');
        if (currentAccountId) select.value = currentAccountId;
    });
}

async function parseImportText() {
    const text = document.getElementById('importText').value.trim();
    if (!text) return toast('请粘贴菜品文本', 'error');

    try {
        const data = await api('/api/import/parse', {method: 'POST', body: {text}});
        if (data.dishes.length === 0) {
            toast('未能从文本中识别出菜品，请检查格式', 'error');
            return;
        }
        importDishes = data.dishes;
        renderImportResults(data.dishes);
        toast(`成功解析 ${data.count} 个菜品`);
    } catch (e) {
        toast('解析失败: ' + e.message, 'error');
    }
}

function renderImportResults(dishes) {
    const container = document.getElementById('importResultsList');
    const totalQty = dishes.reduce((sum, d) => sum + d.quantity, 0);
    document.getElementById('importSummary').textContent =
        `共 ${dishes.length} 种菜品，合计 ${fmtDishQty(totalQty)}（可编辑后确认导入）`;

    container.innerHTML = dishes.map((d, i) => `
        <tr>
            <td><input type="text" value="${d.name}" onchange="importDishes[${i}].name=this.value"
                   style="padding:6px 10px;border:1px solid var(--border);border-radius:4px;width:100%"></td>
            <td><input type="number" value="${d.quantity}" min="0"
                   onchange="importDishes[${i}].quantity=parseInt(this.value)"
                   style="padding:6px 10px;border:1px solid var(--border);border-radius:4px;width:100px"></td>
            <td><button class="btn btn-sm btn-danger" onclick="removeImportItem(${i})">删除</button></td>
        </tr>
    `).join('');
    document.getElementById('importResults').style.display = 'block';
}

function removeImportItem(index) {
    importDishes.splice(index, 1);
    if (importDishes.length === 0) clearImportResults();
    else renderImportResults(importDishes);
}

async function confirmImport() {
    const accountId = document.getElementById('importAccountSelect').value;
    if (!accountId) return toast('请选择导入的目标账号', 'error');
    if (importDishes.length === 0) return toast('没有可导入的菜品', 'error');

    try {
        const result = await api(`/api/dishes/${accountId}/batch`, {
            method: 'POST', body: {dishes: importDishes, source: 'adjust'}
        });
        let msg = `成功导入 ${result.total} 个菜品`;
        if (result.cooking_count > 0) {
            msg += `，其中 ${result.cooking_count} 个菜品已自动记录为做菜`;
        }
        toast(msg);
        clearImport();
        if (parseInt(accountId) === currentAccountId) loadDishes();
    } catch (e) {
        toast(e.message, 'error');
    }
}

function clearImport() {
    document.getElementById('importText').value = '';
    clearImportResults();
}

function clearImportResults() {
    importDishes = [];
    document.getElementById('importResults').style.display = 'none';
}

// ==================== 图片导入 ====================
let imageImportDishes = [];
let imageImportFiles = [];

function updateImageImportAccountSelect() {
    const select = document.getElementById('imageImportAccountSelect');
    if (!select) return;
    api('/api/accounts').then(data => {
        const accounts = data.items || data;
        select.innerHTML = '<option value="">-- 请选择账号 --</option>' +
            accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');
        if (currentAccountId) select.value = currentAccountId;
    });
}

function handleImageSelect(input) {
    const files = Array.from(input.files);
    if (files.length === 0) return;
    imageImportFiles = files;
    renderImagePreviews(files);
}

function renderImagePreviews(files) {
    const container = document.getElementById('imagePreviewList');
    const placeholder = document.getElementById('imageUploadPlaceholder');
    container.innerHTML = '';
    placeholder.style.display = 'none';
    container.style.display = 'flex';

    files.forEach((file, i) => {
        const reader = new FileReader();
        reader.onload = function(e) {
            const item = document.createElement('div');
            item.className = 'image-preview-item';
            item.innerHTML = `
                <img src="${e.target.result}" alt="${file.name}">
                <button class="image-preview-remove" onclick="removeImageFile(${i})" title="移除">×</button>
                <div class="image-preview-name">${file.name}</div>
            `;
            container.appendChild(item);
        };
        reader.readAsDataURL(file);
    });
}

function removeImageFile(index) {
    imageImportFiles.splice(index, 1);
    if (imageImportFiles.length === 0) {
        clearImageImport();
    } else {
        renderImagePreviews(imageImportFiles);
    }
}

// 拖拽上传支持
document.addEventListener('DOMContentLoaded', function() {
    const zone = document.getElementById('imageUploadZone');
    if (!zone) return;

    zone.addEventListener('dragover', function(e) {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.add('dragover');
    });

    zone.addEventListener('dragleave', function(e) {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.remove('dragover');
    });

    zone.addEventListener('drop', function(e) {
        e.preventDefault();
        e.stopPropagation();
        zone.classList.remove('dragover');

        const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
        if (files.length > 0) {
            imageImportFiles = files;
            renderImagePreviews(files);

            // 同步到 file input
            const input = document.getElementById('imageFileInput');
            const dt = new DataTransfer();
            files.forEach(f => dt.items.add(f));
            input.files = dt.files;
        } else {
            toast('请选择图片文件', 'error');
        }
    });
});

async function parseImageForOCR() {
    if (imageImportFiles.length === 0) return toast('请先上传图片', 'error');

    const cols = parseInt(document.getElementById('imageCols').value) || 5;
    const rows = parseInt(document.getElementById('imageRows').value) || 2;
    const accountId = document.getElementById('imageImportAccountSelect').value;
    const total = imageImportFiles.length;

    const btn = document.getElementById('imageParseBtn');
    btn.disabled = true;

    const allDishes = [];

    try {
        for (let i = 0; i < total; i++) {
            btn.textContent = `⏳ 识别中 (${i + 1}/${total})...`;

            const formData = new FormData();
            formData.append('images', imageImportFiles[i]);
            formData.append('cols', cols);
            formData.append('rows', rows);
            if (accountId) {
                formData.append('account_id', accountId);
            }

            const resp = await fetch('/api/import/image', {
                method: 'POST',
                body: formData
            });
            const data = await resp.json();

            if (!resp.ok) {
                throw new Error(data.error || '识别失败');
            }

            if (data.dishes) {
                allDishes.push(...data.dishes);
            }
        }

        if (allDishes.length === 0) {
            toast('未能从图片中识别出菜品，请调整参数后重试', 'error');
            return;
        }

        // 去重：相同菜品只保留一个
        const merged = {};
        for (const d of allDishes) {
            const name = d.name;
            const qty = d.quantity || 0;
            if (!(name in merged)) {
                merged[name] = qty;
            } else if (qty > 0 && merged[name] === 0) {
                merged[name] = qty;
            }
        }

        imageImportDishes = Object.entries(merged).map(([name, quantity]) => ({name, quantity}));
        renderImageImportResults(imageImportDishes);
        toast(`成功从 ${total} 张图片中识别出 ${imageImportDishes.length} 种菜品`);
    } catch (e) {
        toast('识别失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '🔍 开始识别';
    }
}

function renderImageImportResults(dishes) {
    const container = document.getElementById('imageImportResultsList');
    const totalQty = dishes.reduce((sum, d) => sum + d.quantity, 0);
    document.getElementById('imageImportSummary').textContent =
        `共 ${dishes.length} 种菜品，合计 ${fmtDishQty(totalQty)}（可编辑后确认导入）`;

    container.innerHTML = dishes.map((d, i) => `
        <tr>
            <td><input type="text" value="${d.name}" onchange="imageImportDishes[${i}].name=this.value"
                   style="padding:6px 10px;border:1px solid var(--border);border-radius:4px;width:100%"></td>
            <td><input type="number" value="${d.quantity}" min="0"
                   onchange="imageImportDishes[${i}].quantity=parseInt(this.value)"
                   style="padding:6px 10px;border:1px solid var(--border);border-radius:4px;width:100px"></td>
            <td><button class="btn btn-sm btn-danger" onclick="removeImageImportItem(${i})">删除</button></td>
        </tr>
    `).join('');
    document.getElementById('imageImportResults').style.display = 'block';
}

function removeImageImportItem(index) {
    imageImportDishes.splice(index, 1);
    if (imageImportDishes.length === 0) clearImageImportResults();
    else renderImageImportResults(imageImportDishes);
}

async function confirmImageImport() {
    const accountId = document.getElementById('imageImportAccountSelect').value;
    if (!accountId) return toast('请选择导入的目标账号', 'error');
    if (imageImportDishes.length === 0) return toast('没有可导入的菜品', 'error');

    try {
        const result = await api(`/api/dishes/${accountId}/batch`, {
            method: 'POST', body: {dishes: imageImportDishes, source: 'cooked'}
        });
        let msg = `成功导入 ${result.total} 个菜品`;
        if (result.cooking_count > 0) {
            msg += `，其中 ${result.cooking_count} 个菜品已自动记录为做菜`;
        }
        toast(msg);
        clearImageImport();
        if (parseInt(accountId) === currentAccountId) loadDishes();
    } catch (e) {
        toast(e.message, 'error');
    }
}

function clearImageImport() {
    imageImportFiles = [];
    const input = document.getElementById('imageFileInput');
    if (input) input.value = '';
    const container = document.getElementById('imagePreviewList');
    const placeholder = document.getElementById('imageUploadPlaceholder');
    if (container) {
        container.style.display = 'none';
        container.innerHTML = '';
    }
    if (placeholder) placeholder.style.display = '';
    clearImageImportResults();
}

function clearImageImportResults() {
    imageImportDishes = [];
    document.getElementById('imageImportResults').style.display = 'none';
}

// ==================== 菜品管理 ====================
let dishManageData = [];
let dragSrcIndex = null;
let dishManageLoader = null;

async function loadDishManage() {
    try {
        const data = await api('/api/dish-manage');
        const dishes = data.items || data;
        dishManageData = dishes;
        renderDishManage(dishes, data.current_page > 1);

        // 初始化滚动加载
        if (data.current_page === 1) {
            if (dishManageLoader) dishManageLoader.destroy();
            dishManageLoader = new ScrollLoader({
                container: document.getElementById('dishManageTable'),
                loadMore: async (page, perPage) => {
                    const result = await api(`/api/dish-manage?page=${page}&per_page=${perPage}`);
                    dishManageData = [...dishManageData, ...result.items];
                    renderDishManage(result.items, true);
                    return result;
                },
                perPage: 50
            }).init();
        }

        // 更新加载器状态
        if (dishManageLoader) {
            dishManageLoader.hasMore = data.current_page < data.pages;
            if (!dishManageLoader.hasMore) {
                dishManageLoader.endEl.style.display = 'block';
            }
        }
    } catch (e) {
        toast('加载菜品管理失败: ' + e.message, 'error');
    }
}

function renderDishManage(dishes, append = false) {
    const container = document.getElementById('dishManageTable');
    if (dishes.length === 0 && !append) {
        container.innerHTML = '<div class="empty-state"><div class="icon">🧩</div><p>暂无菜品</p></div>';
        return;
    }

    if (append) {
        const tbody = container.querySelector('tbody');
        if (tbody) {
            const startIndex = tbody.querySelectorAll('tr').length;
            tbody.insertAdjacentHTML('beforeend', dishes.map((d, i) => `
                <tr draggable="true" data-index="${startIndex + i}"
                    ondragstart="onDragStart(event, ${startIndex + i})"
                    ondragover="onDragOver(event)"
                    ondrop="onDrop(event, ${startIndex + i})"
                    ondragend="onDragEnd(event)"
                    class="dish-manage-row">
                    <td style="text-align:center;cursor:grab;color:var(--text-light)">⠿</td>
                    <td>${startIndex + i + 1}</td>
                    <td><strong>${d.name}</strong></td>
                    <td style="color:var(--neon-cyan)" title="精确数量: ${d.total_quantity}">${fmtDishQty(d.total_quantity)}</td>
                    <td>
                        <button class="btn btn-sm btn-primary" onclick="pinDish('${d.name}')">📌 置顶</button>
                    </td>
                </tr>
            `).join(''));
        }
    } else {
        container.innerHTML = `
            <table>
                <thead>
                    <tr>
                        <th style="width:40px">拖拽</th>
                        <th>排名</th>
                        <th>菜品名称</th>
                        <th>总库存</th>
                        <th>操作</th>
                    </tr>
                </thead>
                <tbody id="dishManageBody">
                    ${dishes.map((d, i) => `
                        <tr draggable="true" data-index="${i}"
                            ondragstart="onDragStart(event, ${i})"
                            ondragover="onDragOver(event)"
                            ondrop="onDrop(event, ${i})"
                            ondragend="onDragEnd(event)"
                            class="dish-manage-row">
                            <td style="text-align:center;cursor:grab;color:var(--text-light)">⠿</td>
                            <td>${i + 1}</td>
                            <td><strong>${d.name}</strong></td>
                            <td style="color:var(--neon-cyan)" title="精确数量: ${d.total_quantity}">${fmtDishQty(d.total_quantity)}</td>
                            <td>
                                <button class="btn btn-sm btn-primary" onclick="pinDish('${d.name}')">📌 置顶</button>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }
}

function onDragStart(e, index) {
    dragSrcIndex = index;
    e.dataTransfer.effectAllowed = 'move';
    e.target.closest('tr').classList.add('dragging');
}

function onDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const row = e.target.closest('tr');
    if (row && !row.classList.contains('dragging')) {
        row.classList.add('drag-over');
    }
}

function onDrop(e, targetIndex) {
    e.preventDefault();
    document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));

    if (dragSrcIndex === null || dragSrcIndex === targetIndex) return;

    // 交换数据
    const item = dishManageData.splice(dragSrcIndex, 1)[0];
    dishManageData.splice(targetIndex, 0, item);

    // 重新分配 sort_order（从大到小）
    dishManageData.forEach((d, i) => {
        d.sort_order = dishManageData.length - i;
    });

    renderDishManage(dishManageData);
    dragSrcIndex = null;
}

function onDragEnd(e) {
    dragSrcIndex = null;
    document.querySelectorAll('.dragging').forEach(el => el.classList.remove('dragging'));
    document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
}

async function pinDish(name) {
    try {
        await api('/api/dish-manage/pin', {method: 'POST', body: {name}});
        toast(`已置顶「${name}」`);
        loadDishManage();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function saveDishOrder() {
    if (dishManageData.length === 0) return;
    const orders = dishManageData.map((d, i) => ({
        name: d.name,
        sort_order: dishManageData.length - i
    }));
    try {
        await api('/api/dish-manage/sort', {method: 'POST', body: {orders}});
        toast('排序保存成功');
    } catch (e) {
        toast(e.message, 'error');
    }
}

// ==================== 操作日志 ====================
let logsLoader = null;
let selectedLogs = new Set();

function updateLogAccountFilter() {
    const select = document.getElementById('logAccountFilter');
    if (!select) return;
    api('/api/accounts').then(data => {
        const accounts = data.items || data;
        select.innerHTML = '<option value="">全部账号</option>' +
            accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');
    });
}

async function loadLogs() {
    updateLogAccountFilter();

    const accountId = document.getElementById('logAccountFilter').value;
    const logType = document.getElementById('logTypeFilter').value;
    let url = '/api/logs?';
    if (accountId) url += `account_id=${accountId}&`;
    if (logType) url += `type=${logType}&`;

    try {
        const data = await api(url);
        renderLogs(data.items, data.current_page > 1);

        // 初始化滚动加载
        if (data.current_page === 1) {
            selectedLogs.clear();
            updateUndoButton();

            if (logsLoader) logsLoader.destroy();
            logsLoader = new ScrollLoader({
                container: document.getElementById('logList'),
                loadMore: async (page, perPage) => {
                    let loadUrl = `/api/logs?page=${page}&per_page=${perPage}`;
                    const accId = document.getElementById('logAccountFilter').value;
                    const type = document.getElementById('logTypeFilter').value;
                    if (accId) loadUrl += `&account_id=${accId}`;
                    if (type) loadUrl += `&type=${type}`;
                    const result = await api(loadUrl);
                    renderLogs(result.items, true);
                    return result;
                },
                perPage: 50
            }).init();
        }

        // 更新加载器状态
        if (logsLoader) {
            logsLoader.hasMore = data.current_page < data.pages;
            if (!logsLoader.hasMore) {
                logsLoader.endEl.style.display = 'block';
            }
        }
    } catch (e) {
        toast('加载日志失败', 'error');
    }
}

function getLogKey(log) {
    return `${log.type}_${log.id}`;
}

function buildLogRow(log) {
    const key = getLogKey(log);
    const isSelected = selectedLogs.has(key);
    const qtyColor = log.quantity > 0 ? 'var(--neon-green)' : log.quantity < 0 ? 'var(--neon-pink)' : 'var(--text)';

    return `
        <tr>
            <td style="width:40px;text-align:center">
                <input type="checkbox" ${isSelected ? 'checked' : ''}
                    onchange="toggleLogSelection('${key}', this.checked)"
                    style="cursor:pointer;width:16px;height:16px">
            </td>
            <td style="white-space:nowrap">${log.created_at}</td>
            <td>${log.account_name}</td>
            <td>${log.type_label}</td>
            <td>${log.dish_name}</td>
            <td style="color:${qtyColor};font-weight:600">${log.quantity_display}</td>
            <td>
                <button class="btn btn-sm btn-danger" onclick="undoSingleLog('${log.type}', ${log.id})">撤销</button>
            </td>
        </tr>
    `;
}

function renderLogs(logs, append = false) {
    const container = document.getElementById('logList');
    if (logs.length === 0 && !append) {
        container.innerHTML = '<div class="empty-state"><div class="icon">📋</div><p>暂无操作日志</p></div>';
        return;
    }

    // 按精确时间分组（created_at 精确到秒）
    const groups = {};
    const groupOrder = [];
    for (const r of logs) {
        const t = r.created_at || '未知时间';
        if (!groups[t]) {
            groups[t] = [];
            groupOrder.push(t);
        }
        groups[t].push(r);
    }

    if (append) {
        const tbody = container.querySelector('tbody');
        if (tbody) {
            for (const time of groupOrder) {
                tbody.insertAdjacentHTML('beforeend', buildLogGroup(time, groups[time]));
            }
        }
    } else {
        let rowsHtml = '';
        for (const time of groupOrder) {
            rowsHtml += buildLogGroup(time, groups[time]);
        }

        container.innerHTML = `
            <table>
                <thead>
                    <tr>
                        <th style="width:40px;text-align:center">
                            <input type="checkbox" id="selectAllCheckbox" onchange="toggleSelectAll(this.checked)"
                                style="cursor:pointer;width:16px;height:16px">
                        </th>
                        <th>时间</th>
                        <th>账号</th>
                        <th>类型</th>
                        <th>菜品</th>
                        <th>数量</th>
                        <th>操作</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsHtml}
                </tbody>
            </table>
        `;
    }
}

function buildLogGroup(time, logs) {
    const safeTime = time.replace(/'/g, "\\'");
    const accounts = [...new Set(logs.map(r => r.account_name))];
    const accountText = accounts.join('、');
    return `
        <tr class="log-group-header collapsed" data-group-time="${safeTime}">
            <td style="text-align:center">
                <input type="checkbox" onchange="toggleLogGroup('${safeTime}', this.checked)"
                    style="cursor:pointer;width:16px;height:16px">
            </td>
            <td colspan="6" style="font-weight:600;color:var(--neon-cyan);cursor:pointer;user-select:none"
                onclick="toggleLogExpand('${safeTime}')">
                <span class="log-group-arrow">▶</span>
                ${time}（${accountText} · ${logs.length} 条）
            </td>
        </tr>
        ${logs.map(r => buildLogRow(r, true)).join('')}
    `;
}

function toggleLogExpand(time) {
    const header = document.querySelector(`.log-group-header[data-group-time="${time}"]`);
    if (!header) return;

    const isCollapsed = header.classList.contains('collapsed');
    const arrow = header.querySelector('.log-group-arrow');

    // 切换展开/收缩
    let sibling = header.nextElementSibling;
    while (sibling && !sibling.classList.contains('log-group-header')) {
        sibling.style.display = isCollapsed ? '' : 'none';
        sibling = sibling.nextElementSibling;
    }

    header.classList.toggle('collapsed');
    if (arrow) arrow.textContent = isCollapsed ? '▼' : '▶';
}

function toggleLogGroup(time, checked) {
    const header = document.querySelector(`.log-group-header[data-group-time="${time}"]`);
    if (!header) return;

    header.querySelector('input[type=checkbox]').checked = checked;

    let sibling = header.nextElementSibling;
    while (sibling && !sibling.classList.contains('log-group-header')) {
        const cb = sibling.querySelector('input[type=checkbox]');
        if (cb) {
            cb.checked = checked;
            const key = cb.getAttribute('onchange')?.match(/'([^']+)'/)?.[1];
            if (key) {
                if (checked) selectedLogs.add(key);
                else selectedLogs.delete(key);
            }
        }
        sibling = sibling.nextElementSibling;
    }
    updateUndoButton();
}

function buildLogRow(log, hidden = false) {
    const key = getLogKey(log);
    const isSelected = selectedLogs.has(key);
    const qtyColor = log.quantity > 0 ? 'var(--neon-green)' : log.quantity < 0 ? 'var(--neon-pink)' : 'var(--text)';

    return `
        <tr ${hidden ? 'style="display:none"' : ''}>
            <td style="width:40px;text-align:center">
                <input type="checkbox" ${isSelected ? 'checked' : ''}
                    onchange="toggleLogSelection('${key}', this.checked)"
                    style="cursor:pointer;width:16px;height:16px">
            </td>
            <td style="white-space:nowrap">${log.created_at}</td>
            <td>${log.account_name}</td>
            <td>${log.type_label}</td>
            <td>${log.dish_name}</td>
            <td style="color:${qtyColor};font-weight:600">${log.quantity_display}</td>
            <td>
                <button class="btn btn-sm btn-danger" onclick="undoSingleLog('${log.type}', ${log.id})">撤销</button>
            </td>
        </tr>
    `;
}

function toggleLogSelection(key, checked) {
    if (checked) {
        selectedLogs.add(key);
    } else {
        selectedLogs.delete(key);
    }
    updateUndoButton();
}

function selectAllLogs() {
    const selectAllCheckbox = document.getElementById('selectAllCheckbox');
    if (selectAllCheckbox) {
        selectAllCheckbox.checked = !selectAllCheckbox.checked;
        toggleSelectAll(selectAllCheckbox.checked);
    }
}

// toggleSelectAll 需要处理收缩状态的行
function toggleSelectAll(checked) {
    const checkboxes = document.querySelectorAll('#logList tbody input[type="checkbox"]');
    checkboxes.forEach(cb => {
        // 跳过分组头的 checkbox（通过 onchange 区分）
        const onchange = cb.getAttribute('onchange') || '';
        if (onchange.includes('toggleLogGroup')) return;

        cb.checked = checked;
        const key = onchange.match(/'([^']+)'/)?.[1];
        if (key) {
            if (checked) selectedLogs.add(key);
            else selectedLogs.delete(key);
        }
    });
    // 同步所有分组头 checkbox
    document.querySelectorAll('.log-group-header input[type="checkbox"]').forEach(cb => {
        cb.checked = checked;
    });
    updateUndoButton();
}

function updateUndoButton() {
    const btn = document.getElementById('undoBtn');
    if (btn) {
        btn.textContent = `撤销选中 (${selectedLogs.size})`;
        btn.disabled = selectedLogs.size === 0;
    }
}

async function undoSingleLog(type, id) {
    if (!confirm('确定撤销此操作？')) return;
    try {
        const result = await api('/api/logs/undo', {
            method: 'POST', body: {logs: [{type, id}]}
        });
        toast(result.message);
        loadLogs();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function undoSelectedLogs() {
    if (selectedLogs.size === 0) return;
    if (!confirm(`确定撤销选中的 ${selectedLogs.size} 条操作？`)) return;

    const logs = Array.from(selectedLogs).map(key => {
        const [type, id] = key.split('_');
        return {type, id: parseInt(id)};
    });

    try {
        const result = await api('/api/logs/undo', {
            method: 'POST', body: {logs}
        });
        toast(result.message);
        selectedLogs.clear();
        loadLogs();
    } catch (e) {
        toast(e.message, 'error');
    }
}

// ==================== 菜品库存 ====================
let dishStockLoader = null;

function updateDishStockAccountFilter() {
    const select = document.getElementById('dishStockAccountFilter');
    if (!select) return;
    api('/api/accounts').then(data => {
        const accounts = data.items || data;
        select.innerHTML = '<option value="">全部账号</option>' +
            accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join('');
    });
}

async function loadDishStock() {
    updateDishStockAccountFilter();
    loadDishStockData();
}

async function loadDishStockData(search) {
    const accountId = document.getElementById('dishStockAccountFilter').value;
    const keyword = search !== undefined ? search : (document.getElementById('dishStockSearch')?.value || '').trim();
    const searchParam = keyword ? `&search=${encodeURIComponent(keyword)}` : '';
    const baseParams = accountId ? `account_id=${accountId}` : '';
    const joinChar = baseParams ? '&' : '';
    const url = `/api/stats/dishes?${baseParams}${joinChar}page=1&per_page=50${searchParam}`;

    try {
        const data = await api(url);
        renderDishStock(data, false);

        if (dishStockLoader) dishStockLoader.destroy();
        dishStockLoader = new ScrollLoader({
            container: document.getElementById('dishStockContent'),
            loadMore: async (page, perPage) => {
                const loadUrl = `/api/stats/dishes?${baseParams}${joinChar}page=${page}&per_page=${perPage}${searchParam}`;
                const result = await api(loadUrl);
                renderDishStock(result, true);
                return result;
            },
            perPage: 50
        }).init();

        if (dishStockLoader) {
            dishStockLoader.hasMore = data.current_page < data.pages;
            if (!dishStockLoader.hasMore) {
                dishStockLoader.endEl.style.display = 'block';
            }
        }
    } catch (e) {
        toast('加载菜品库存失败', 'error');
    }
}

const _debouncedLoadDishStock = debounce(() => loadDishStockData());

function filterDishStock() {
    _debouncedLoadDishStock();
}

/** 格式化统计单元格：做菜xx万 / 卖出xx万 */
function fmtStatCell(cooked, sold) {
    const parts = [];
    if (cooked > 0) parts.push(`<span style="color:var(--neon-pink)" title="精确数量: ${cooked}">做${fmtDishQty(cooked)}</span>`);
    if (sold > 0) parts.push(`<span style="color:var(--neon-green)" title="精确数量: ${sold}">卖${fmtDishQty(sold)}</span>`);
    return parts.join(' ') || '<span style="color:#444466">-</span>';
}

function buildDishStockRow(d, i, isSingleAccount) {
    const qty = isSingleAccount ? d.quantity : d.total_quantity;
    const qtyStyle = isSingleAccount ? '' : ' style="color:var(--neon-cyan);font-weight:700"';
    const nameCell = isSingleAccount ? `<td>${d.name}</td>` : `<td><strong>${d.name}</strong></td>`;
    const safeName = d.name.replace(/'/g, "\\'").replace(/"/g, "&quot;");
    const detailCell = isSingleAccount ? '' : `
        <td>
            <div class="progress-cell" onclick="toggleAccountDetail(this, '${safeName}')">
            </div>
        </td>`;

    return `
        <tr class="dish-stock-row">
            <td>${i + 1}</td>
            ${nameCell}
            <td${qtyStyle} title="精确数量: ${qty}"><strong>${fmtDishQty(qty)}</strong></td>
            <td>${fmtStatCell(d.day_cooked, d.day_sold)}</td>
            <td>${fmtStatCell(d.week_cooked, d.week_sold)}</td>
            <td>${fmtStatCell(d.month_cooked, d.month_sold)}</td>
            ${detailCell}
        </tr>
    `;
}

async function toggleAccountDetail(cell, dishName) {
    const row = cell.closest('tr');
    const existingDetail = row.nextElementSibling;

    // 如果已展开，则收起
    if (existingDetail && existingDetail.classList.contains('account-detail-row')) {
        existingDetail.remove();
        cell.classList.remove('expanded');
        return;
    }

    cell.classList.add('loading');

    try {
        const data = await api(`/api/dish-stock/detail?name=${encodeURIComponent(dishName)}`);
        const accounts = data.accounts || [];

        if (accounts.length === 0) {
            toast('暂无各账号库存数据', 'error');
            cell.classList.remove('loading');
            return;
        }

        const colCount = row.cells.length;
        const detailHtml = `
            <tr class="account-detail-row">
                <td colspan="${colCount}" style="padding:0">
                    <div class="account-detail-panel">
                        <div class="account-detail-header">📦 「${dishName}」各账号库存明细</div>
                        <table class="account-detail-table">
                            <thead>
                                <tr>
                                    <th>账号</th>
                                    <th>库存数量</th>
                                    <th>最后更新</th>
                                    <th>本日做菜</th>
                                    <th>本日卖出</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${accounts.map(a => `
                                    <tr>
                                        <td><span class="account-tag">${a.account_name}</span></td>
                                        <td title="精确数量: ${a.quantity}"><strong style="color:var(--neon-cyan)">${fmtDishQty(a.quantity)}</strong></td>
                                        <td>${a.updated_at || '-'}</td>
                                        <td>${a.day_cooked > 0 ? `<span style="color:var(--neon-pink)" title="精确数量: ${a.day_cooked}">+${fmtDishQty(a.day_cooked)}</span>` : '<span style="color:#444466">-</span>'}</td>
                                        <td>${a.day_sold > 0 ? `<span style="color:var(--neon-green)" title="精确数量: ${a.day_sold}">-${fmtDishQty(a.day_sold)}</span>` : '<span style="color:#444466">-</span>'}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </td>
            </tr>
        `;

        row.insertAdjacentHTML('afterend', detailHtml);
        cell.classList.remove('loading');
        cell.classList.add('expanded');
    } catch (e) {
        toast('加载账号详情失败: ' + e.message, 'error');
        cell.classList.remove('loading');
    }
}

function renderDishStock(data, append = false) {
    const container = document.getElementById('dishStockContent');
    const isSingleAccount = !!data.account_filter && data.account_filter !== '全部账号';

    if (append) {
        const tbody = container.querySelector('tbody');
        if (tbody) {
            const startIndex = tbody.querySelectorAll('tr.dish-stock-row').length;
            tbody.insertAdjacentHTML('beforeend', data.dishes.map((d, i) => buildDishStockRow(d, startIndex + i, isSingleAccount)).join(''));
        }
        return;
    }

    const qtyHeader = isSingleAccount ? '当前库存' : '总库存';
    const expandHeader = isSingleAccount ? '' : '<th style="width:100px">详情</th>';

    let html = `
        <div class="stats-detail">
            <div class="detail-card">
                <div class="label">菜品总量</div>
                <div class="value" style="color:var(--neon-cyan)" title="精确数量: ${data.total_quantity}">${fmtDishQty(data.total_quantity)}</div>
                <div class="sub">${data.dish_count} 种菜品</div>
            </div>
            <div class="detail-card">
                <div class="label">筛选范围</div>
                <div class="value" style="font-size:18px">${data.account_filter}</div>
                <div class="sub">${data.dish_count} 种菜品</div>
            </div>
            ${data.last_updated ? `<div class="detail-card">
                <div class="label">最后更新</div>
                <div class="value" style="font-size:16px;color:var(--neon-cyan)">${data.last_updated}</div>
                <div class="sub">最新操作时间</div>
            </div>` : ''}
        </div>
        <h3 style="margin:20px 0 15px">📊 菜品库存明细</h3>
    `;

    if (data.dishes.length === 0) {
        html += '<div class="empty-state"><div class="icon">📦</div><p>暂无菜品数据</p></div>';
    } else {
        html += `
            <div class="table-container">
                <table>
                    <thead>
                        <tr><th>排名</th><th>菜品名称</th><th>${qtyHeader}</th><th>本日</th><th>本周</th><th>本月</th>${expandHeader}</tr>
                    </thead>
                    <tbody>
                        ${data.dishes.map((d, i) => buildDishStockRow(d, i, isSingleAccount)).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }

    container.innerHTML = html;
}

// ==================== 数据概览 ====================
async function loadDashboard() {
    try {
        const data = await api('/api/stats/all');
        renderDashboard(data.accounts, data.last_updated);
    } catch (e) {
        document.getElementById('dashboardSummary').innerHTML = '';
        document.getElementById('allAccountsStats').innerHTML =
            '<div class="empty-state"><div class="icon">📊</div><p>请先添加账号</p></div>';
    }
}

function renderDashboard(accounts, lastUpdated) {
    const summaryEl = document.getElementById('dashboardSummary');
    const container = document.getElementById('allAccountsStats');

    if (accounts.length === 0) {
        summaryEl.innerHTML = '';
        container.innerHTML = '<div class="empty-state"><div class="icon">📊</div><p>暂无账号数据，请先添加账号</p></div>';
        return;
    }

    // 汇总
    const totalQty = accounts.reduce((s, a) => s + a.total_quantity, 0);
    const totalDailyCooked = accounts.reduce((s, a) => s + a.daily_cooked, 0);
    const totalDailySold = accounts.reduce((s, a) => s + a.daily_sold, 0);
    const totalWeeklyCooked = accounts.reduce((s, a) => s + a.weekly_cooked, 0);
    const totalWeeklySold = accounts.reduce((s, a) => s + a.weekly_sold, 0);
    const totalMonthlyCooked = accounts.reduce((s, a) => s + a.monthly_cooked, 0);
    const totalMonthlySold = accounts.reduce((s, a) => s + a.monthly_sold, 0);

    summaryEl.innerHTML = `
        <div class="detail-card">
            <div class="label">菜品总库存</div>
            <div class="value" style="color:var(--neon-cyan)" title="精确数量: ${totalQty}">${fmtDishQty(totalQty)}</div>
            <div class="sub">${accounts.length} 个账号</div>
        </div>
        ${lastUpdated ? `<div class="detail-card">
            <div class="label">最后更新</div>
            <div class="value" style="font-size:16px;color:var(--neon-cyan)">${lastUpdated}</div>
            <div class="sub">最新操作时间</div>
        </div>` : ''}
        <div class="detail-card">
            <div class="label">今日做菜 / 卖出</div>
            <div class="value" style="color:var(--neon-pink)" title="精确数量: ${totalDailyCooked}">${fmtDishQty(totalDailyCooked)}</div>
            <div class="sub" style="color:var(--neon-green)" title="精确数量: ${totalDailySold}">卖出 ${fmtDishQty(totalDailySold)}</div>
        </div>
        <div class="detail-card">
            <div class="label">本周做菜 / 卖出</div>
            <div class="value" style="color:var(--neon-pink)" title="精确数量: ${totalWeeklyCooked}">${fmtDishQty(totalWeeklyCooked)}</div>
            <div class="sub" style="color:var(--neon-green)" title="精确数量: ${totalWeeklySold}">卖出 ${fmtDishQty(totalWeeklySold)}</div>
        </div>
        <div class="detail-card">
            <div class="label">本月做菜 / 卖出</div>
            <div class="value" style="color:var(--neon-pink)" title="精确数量: ${totalMonthlyCooked}">${fmtDishQty(totalMonthlyCooked)}</div>
            <div class="sub" style="color:var(--neon-green)" title="精确数量: ${totalMonthlySold}">卖出 ${fmtDishQty(totalMonthlySold)}</div>
        </div>
    `;

    container.innerHTML = accounts.map(a => `
        <div class="stat-card" onclick="selectAccount(${a.account.id});showPanel('inventory')" style="cursor:pointer">
            <h3>
                <span class="account-tag">${a.account.name}</span>
            </h3>
            <div class="stat-row">
                <span class="stat-label">菜品库存</span>
                <span class="stat-value" style="color:var(--neon-cyan)" title="精确数量: ${a.total_quantity}">${fmtDishQty(a.total_quantity)}</span>
            </div>
            <div class="stat-row">
                <span class="stat-label">菜品种类</span>
                <span class="stat-value">${a.dish_count}</span>
            </div>
        </div>
    `).join('');

    // 加载趋势图
    loadTrendChart('daily');
}

// ==================== 趋势折线图 ====================
let trendChart = null;
let trendCurrentPeriod = 'daily';
const trendSeriesVisible = { cooked: true, sold: true };

async function loadTrendChart(period) {
    trendCurrentPeriod = period;
    // 更新按钮状态
    document.querySelectorAll('.trend-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.period === period);
    });
    try {
        const data = await api(`/api/stats/trend?period=${period}`);
        renderTrendChart(data.data);
    } catch (e) {
        console.error('加载趋势数据失败:', e);
    }
}

function renderTrendChart(data) {
    const canvas = document.getElementById('trendChart');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    if (trendChart) {
        trendChart.destroy();
    }

    const labels = data.map(d => d.label);
    const cookedData = data.map(d => d.cooked);
    const soldData = data.map(d => d.sold);

    trendChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [
                {
                    label: '做菜',
                    data: cookedData,
                    borderColor: '#ff00aa',
                    backgroundColor: 'rgba(255, 0, 170, 0.1)',
                    borderWidth: 2,
                    pointRadius: 3,
                    pointBackgroundColor: '#ff00aa',
                    pointBorderColor: '#ff00aa',
                    pointHoverRadius: 6,
                    tension: 0.3,
                    fill: true,
                    hidden: !trendSeriesVisible.cooked
                },
                {
                    label: '卖出',
                    data: soldData,
                    borderColor: '#00ff88',
                    backgroundColor: 'rgba(0, 255, 136, 0.1)',
                    borderWidth: 2,
                    pointRadius: 3,
                    pointBackgroundColor: '#00ff88',
                    pointBorderColor: '#00ff88',
                    pointHoverRadius: 6,
                    tension: 0.3,
                    fill: true,
                    hidden: !trendSeriesVisible.sold
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                mode: 'index',
                intersect: false
            },
            plugins: {
                legend: {
                    display: false  // 使用自定义图例按钮
                },
                tooltip: {
                    backgroundColor: 'rgba(10, 10, 26, 0.9)',
                    titleColor: '#00f0ff',
                    bodyColor: '#e0e0e0',
                    borderColor: 'rgba(0, 240, 255, 0.3)',
                    borderWidth: 1,
                    padding: 12,
                    displayColors: true,
                    callbacks: {
                        label: function(context) {
                            const v = context.parsed.y;
                            if (v >= 10000) {
                                return `${context.dataset.label}: ${(v / 10000).toFixed(1)}万`;
                            }
                            return `${context.dataset.label}: ${v}`;
                        }
                    }
                }
            },
            scales: {
                x: {
                    ticks: {
                        color: '#8888aa',
                        maxRotation: 45,
                        font: { size: 11 }
                    },
                    grid: {
                        color: 'rgba(255, 255, 255, 0.05)',
                        drawBorder: false
                    }
                },
                y: {
                    beginAtZero: true,
                    ticks: {
                        color: '#8888aa',
                        precision: 0,
                        font: { size: 11 },
                        callback: function(value) {
                            if (value >= 10000) {
                                return (value / 10000).toFixed(1) + '万';
                            }
                            return value;
                        }
                    },
                    grid: {
                        color: 'rgba(255, 255, 255, 0.05)',
                        drawBorder: false
                    }
                }
            }
        }
    });
}

// 趋势图 - 周期按钮事件
document.addEventListener('click', function(e) {
    const periodBtn = e.target.closest('.trend-btn');
    if (periodBtn) {
        loadTrendChart(periodBtn.dataset.period);
        return;
    }

    const legendBtn = e.target.closest('.trend-legend-btn');
    if (legendBtn && trendChart) {
        const series = legendBtn.dataset.series;
        trendSeriesVisible[series] = !trendSeriesVisible[series];
        legendBtn.classList.toggle('active', trendSeriesVisible[series]);

        const datasetIndex = series === 'cooked' ? 0 : 1;
        const meta = trendChart.getDatasetMeta(datasetIndex);
        meta.hidden = !trendSeriesVisible[series];
        trendChart.update();
    }
});

// ==================== 订单管理 ====================
let ordersLoader = null;

async function loadOrders() {
    try {
        const data = await api('/api/orders');
        const orders = data.items || data;
        renderOrders(orders, data.current_page > 1);

        // 初始化滚动加载
        if (data.current_page === 1) {
            if (ordersLoader) ordersLoader.destroy();
            ordersLoader = new ScrollLoader({
                container: document.getElementById('orderList'),
                loadMore: async (page, perPage) => {
                    const result = await api(`/api/orders?page=${page}&per_page=${perPage}`);
                    renderOrders(result.items, true);
                    return result;
                },
                perPage: 20
            }).init();
        }

        // 更新加载器状态
        if (ordersLoader) {
            ordersLoader.hasMore = data.current_page < data.pages;
            if (!ordersLoader.hasMore) {
                ordersLoader.endEl.style.display = 'block';
            }
        }
    } catch (e) {
        toast('加载订单失败: ' + e.message, 'error');
    }
}

function renderOrders(orders, append = false) {
    const container = document.getElementById('orderList');
    if (orders.length === 0 && !append) {
        container.innerHTML = '<div class="empty-state"><div class="icon">📝</div><p>暂无订单</p></div>';
        return;
    }

    const paymentLabel = t => t === 'gold' ? '🪙 金币' : '💵 现金';
    const progressColor = p => p >= 100 ? 'var(--neon-cyan)' : p > 0 ? 'var(--neon-pink)' : 'var(--text-light)';

    const statusLabel = s => {
        if (s === 'completed') return '<span class="order-status order-status-done">✅ 已完成</span>';
        if (s === 'queued') return '<span class="order-status order-status-queued">📋 排单中</span>';
        return '<span class="order-status order-status-pending">⏳ 进行中</span>';
    };

    const buildOrderHtml = (o, i) => `
        <div class="order-card ${o.status === 'completed' ? 'order-completed' : ''}" data-index="${i}" data-id="${o.id}"
             ondragover="onDragOver(event)"
             ondrop="onOrderDrop(event,${i})">
            <div class="order-header">
                <div class="order-header-left">
                    <span class="order-drag-handle" draggable="true" ondragstart="onOrderDragStart(event,${i})" ondragend="onDragEnd(event)">⠿</span>
                    <strong class="order-customer">${o.customer_name}</strong>
                    <span class="order-qty">共 ${fmtQty(o.total_quantity)}</span>
                    <span class="order-payment">${paymentLabel(o.payment_type)}</span>
                    ${statusLabel(o.status)}
                </div>
                <div class="order-header-right">
                    <div class="progress-cell" onclick="toggleProgressDetail(${o.id})">
                        <div class="progress-bar-bg">
                            <div class="progress-bar-fill" style="width:${o.progress}%;background:${progressColor(o.progress)}"></div>
                        </div>
                        <span style="font-size:12px;color:${progressColor(o.progress)}">${o.progress}%</span>
                    </div>
                    <div class="order-actions">
                        <select class="status-select" onchange="changeOrderStatus(${o.id}, this.value)" style="padding:4px 8px;border:1px solid var(--border);border-radius:2px;background:var(--bg);color:var(--text);font-size:12px">
                            <option value="queued" ${o.status === 'queued' ? 'selected' : ''}>📋 排单中</option>
                            <option value="in_progress" ${o.status === 'in_progress' ? 'selected' : ''}>⏳ 进行中</option>
                            <option value="completed" ${o.status === 'completed' ? 'selected' : ''}>✅ 已完成</option>
                        </select>
                        <button class="btn btn-sm btn-secondary" onclick="editOrder(${o.id})">编辑</button>
                        <button class="btn btn-sm btn-danger" onclick="deleteOrder(${o.id})">删除</button>
                    </div>
                </div>
            </div>
            ${o.note ? `<div class="order-note">📝 ${o.note}</div>` : ''}
            <div id="progressDetail${o.id}" class="progress-detail" style="display:none">
                <div class="order-items-table">
                    <table>
                        <thead><tr><th>菜品</th><th>总量</th><th>已交付</th><th>进度</th><th>调整</th></tr></thead>
                        <tbody>
                            ${o.items.map(item => `
                                <tr data-item-id="${item.id}">
                                    <td>${item.dish_name}</td>
                                    <td>${fmtQty(item.quantity)}</td>
                                    <td>${fmtQty(item.delivered_qty)}</td>
                                    <td style="color:${progressColor(item.progress)}">${item.progress}%</td>
                                    <td style="display:flex;align-items:center;gap:8px">
                                        <input type="number" min="0" max="${item.quantity}" value="${item.delivered_qty}"
                                            onchange="updateItemDelivery(${item.id}, this.value)"
                                            style="width:80px;padding:4px 8px;border:1px solid var(--border);border-radius:2px;background:var(--bg);color:var(--text);font-size:12px">
                                        <input type="range" min="0" max="${item.quantity}" value="${item.delivered_qty}"
                                            oninput="this.previousElementSibling.value=this.value;updateItemDelivery(${item.id}, this.value)"
                                            style="width:100px;accent-color:var(--neon-cyan)">
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

    if (append) {
        // 追加订单卡片
        const startIndex = container.querySelectorAll('.order-card').length;
        orders.forEach((o, i) => {
            container.insertAdjacentHTML('beforeend', buildOrderHtml(o, startIndex + i));
        });
    } else {
        container.innerHTML = orders.map((o, i) => buildOrderHtml(o, i)).join('');
    }

    window._ordersData = append ? [...(window._ordersData || []), ...orders] : orders;
}

function toggleProgressDetail(id) {
    const el = document.getElementById('progressDetail' + id);
    if (!el) return;
    const isHidden = el.style.display === 'none';
    el.style.display = isHidden ? 'block' : 'none';
    // 切换箭头方向
    const card = el.closest('.order-card');
    if (card) {
        const progressCell = card.querySelector('.progress-cell');
        if (progressCell) {
            progressCell.classList.toggle('expanded', isHidden);
        }
    }
}

async function updateItemDelivery(itemId, value) {
    try {
        const deliveredQty = parseInt(value);
        await api(`/api/orders/item/${itemId}/deliver`, {method: 'POST', body: {delivered_qty: deliveredQty}});

        // 更新本地数据，不重新加载列表
        const orders = window._ordersData || [];
        for (const order of orders) {
            const item = order.items.find(i => i.id === itemId);
            if (item) {
                item.delivered_qty = deliveredQty;
                item.progress = item.quantity > 0 ? Math.round((deliveredQty / item.quantity) * 100) : 0;

                // 重新计算订单总进度
                const totalQty = order.items.reduce((sum, i) => sum + i.quantity, 0);
                const totalDelivered = order.items.reduce((sum, i) => sum + i.delivered_qty, 0);
                order.progress = totalQty > 0 ? Math.round((totalDelivered / totalQty) * 100) : 0;

                // 更新进度条显示
                const card = document.querySelector(`.order-card[data-id="${order.id}"]`);
                if (card) {
                    const progressFill = card.querySelector('.progress-bar-fill');
                    const progressText = card.querySelector('.progress-cell span');
                    if (progressFill) {
                        progressFill.style.width = `${order.progress}%`;
                        const color = order.progress >= 100 ? 'var(--neon-cyan)' : order.progress > 0 ? 'var(--neon-pink)' : 'var(--text-light)';
                        progressFill.style.background = color;
                    }
                    if (progressText) {
                        progressText.textContent = `${order.progress}%`;
                        progressText.style.color = order.progress >= 100 ? 'var(--neon-cyan)' : order.progress > 0 ? 'var(--neon-pink)' : 'var(--text-light)';
                    }

                    // 更新详情面板中的已交付数量和进度
                    const detailPanel = document.getElementById(`progressDetail${order.id}`);
                    if (detailPanel) {
                        const row = detailPanel.querySelector(`tr[data-item-id="${itemId}"]`);
                        if (row) {
                            const cells = row.querySelectorAll('td');
                            if (cells.length >= 4) {
                                cells[2].textContent = fmtQty(deliveredQty);
                                cells[3].textContent = `${item.progress}%`;
                                cells[3].style.color = item.progress >= 100 ? 'var(--neon-cyan)' : item.progress > 0 ? 'var(--neon-pink)' : 'var(--text-light)';
                            }
                        }
                    }
                }
                break;
            }
        }
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function completeOrder(orderId) {
    if (!confirm('确定标记为已完成？')) return;
    try {
        await api(`/api/orders/${orderId}/complete`, {method: 'POST'});
        toast('订单已完成');
        loadOrders();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function reopenOrder(orderId) {
    try {
        await api(`/api/orders/${orderId}/reopen`, {method: 'POST'});
        toast('订单已重新打开');
        loadOrders();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function changeOrderStatus(orderId, newStatus) {
    try {
        await api(`/api/orders/${orderId}/status`, {method: 'POST', body: {status: newStatus}});
        const labels = {queued: '排单中', in_progress: '进行中', completed: '已完成'};
        toast(`订单状态已更新为：${labels[newStatus]}`);
        loadOrders();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function deleteOrder(orderId) {
    if (!confirm('确定删除此订单？')) return;
    try {
        await api(`/api/orders/${orderId}`, {method: 'DELETE'});
        toast('删除成功');
        loadOrders();
    } catch (e) {
        toast(e.message, 'error');
    }
}

// 订单表单
let orderItemRows = [];

function showOrderForm(editData) {
    const form = document.getElementById('orderForm');
    form.style.display = 'block';
    document.getElementById('orderFormTitle').textContent = editData ? '编辑订单' : '新建订单';
    document.getElementById('orderEditId').value = editData ? editData.id : '';
    document.getElementById('orderCustomerName').value = editData ? editData.customer_name : '';
    document.getElementById('orderPaymentType').value = editData ? editData.payment_type : 'gold';
    document.getElementById('orderNote').value = editData ? editData.note : '';

    // 初始化子项
    orderItemRows = [];
    if (editData && editData.items) {
        editData.items.forEach(item => {
            orderItemRows.push({dish_name: item.dish_name, quantity: item.quantity, delivered_qty: item.delivered_qty});
        });
    }
    renderOrderItemRows();
}

function hideOrderForm() {
    document.getElementById('orderForm').style.display = 'none';
}

function addOrderItemRow() {
    orderItemRows.push({dish_name: '', quantity: 0, delivered_qty: 0});
    renderOrderItemRows();
}

function removeOrderItemRow(index) {
    orderItemRows.splice(index, 1);
    renderOrderItemRows();
}

function renderOrderItemRows() {
    const container = document.getElementById('orderItemsList');
    if (orderItemRows.length === 0) {
        container.innerHTML = '<p style="color:var(--text-light);font-size:12px">点击下方按钮添加菜品</p>';
        return;
    }
    container.innerHTML = `
        <div class="order-item-row order-item-header">
            <span style="flex:2;font-size:11px;color:var(--text-light)">菜品名称</span>
            <span style="flex:1;font-size:11px;color:var(--text-light)">总量</span>
            <span style="flex:1;font-size:11px;color:var(--text-light)">已交付</span>
            <span style="width:60px"></span>
        </div>
    ` + orderItemRows.map((row, i) => `
        <div class="order-item-row">
            <input type="text" placeholder="菜品名称" value="${row.dish_name}"
                onchange="orderItemRows[${i}].dish_name=this.value" style="flex:2">
            <input type="number" placeholder="数量" min="0" value="${row.quantity || ''}"
                onchange="orderItemRows[${i}].quantity=parseInt(this.value)||0" style="flex:1">
            <input type="number" placeholder="已交付" min="0" value="${row.delivered_qty || ''}"
                onchange="orderItemRows[${i}].delivered_qty=parseInt(this.value)||0" style="flex:1">
            <button class="btn btn-sm btn-danger" onclick="removeOrderItemRow(${i})" style="width:60px">删除</button>
        </div>
    `).join('');
}

async function saveOrder() {
    const editId = document.getElementById('orderEditId').value;
    const data = {
        customer_name: document.getElementById('orderCustomerName').value.trim(),
        payment_type: document.getElementById('orderPaymentType').value,
        note: document.getElementById('orderNote').value.trim(),
        items: orderItemRows.filter(r => r.dish_name && r.quantity > 0)
    };

    if (!data.customer_name) return toast('请填写客户名称', 'error');
    if (data.items.length === 0) return toast('请至少添加一个菜品', 'error');

    try {
        if (editId) {
            await api(`/api/orders/${editId}`, {method: 'PUT', body: data});
            toast('订单更新成功');
        } else {
            await api('/api/orders', {method: 'POST', body: data});
            toast('订单创建成功');
        }
        hideOrderForm();
        loadOrders();
    } catch (e) {
        toast(e.message, 'error');
    }
}

async function editOrder(orderId) {
    const orders = window._ordersData || [];
    const order = orders.find(o => o.id === orderId);
    if (order) showOrderForm(order);
}

// 订单拖拽
let orderDragSrc = null;
function onOrderDragStart(e, index) {
    orderDragSrc = index;
    e.dataTransfer.effectAllowed = 'move';
    e.target.closest('.order-card').classList.add('dragging');
}

function onOrderDrop(e, targetIndex) {
    e.preventDefault();
    document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
    if (orderDragSrc === null || orderDragSrc === targetIndex) return;

    const orders = window._ordersData || [];
    const item = orders.splice(orderDragSrc, 1)[0];
    orders.splice(targetIndex, 0, item);

    const sortData = orders.map((o, i) => ({id: o.id, sort_order: orders.length - i}));
    api('/api/orders/sort', {method: 'POST', body: {orders: sortData}})
        .then(() => loadOrders())
        .catch(e => toast(e.message, 'error'));

    orderDragSrc = null;
}

// ==================== 订单统计 ====================
let orderStatsLoader = null;
let orderStatsClickHandler = null;

async function loadOrderStats() {
    try {
        const [stats, ordersData] = await Promise.all([
            api('/api/orders/stats'),
            api('/api/orders')
        ]);
        const orders = ordersData.items || ordersData;
        renderOrderStats(stats, orders, ordersData.current_page > 1);

        // 初始化滚动加载
        if (ordersData.current_page === 1) {
            if (orderStatsLoader) orderStatsLoader.destroy();
            orderStatsLoader = new ScrollLoader({
                container: document.getElementById('orderStatsContent'),
                loadMore: async (page, perPage) => {
                    const result = await api(`/api/orders?page=${page}&per_page=${perPage}`);
                    renderOrderStats(null, result.items, true);
                    return result;
                },
                perPage: 20
            }).init();

            // 使用事件委托处理进度单元格点击（替代内联onclick）
            const statsContainer = document.getElementById('orderStatsContent');
            if (orderStatsClickHandler) {
                statsContainer.removeEventListener('click', orderStatsClickHandler);
            }
            orderStatsClickHandler = function(e) {
                const progressCell = e.target.closest('.progress-cell');
                if (!progressCell) return;
                const card = progressCell.closest('.order-card');
                if (!card) return;
                const id = card.dataset.id;
                if (id) toggleProgressDetail(id);
            };
            statsContainer.addEventListener('click', orderStatsClickHandler);
        }

        // 更新加载器状态
        if (orderStatsLoader) {
            orderStatsLoader.hasMore = ordersData.current_page < ordersData.pages;
            if (!orderStatsLoader.hasMore) {
                orderStatsLoader.endEl.style.display = 'block';
            }
        }
    } catch (e) {
        toast('加载订单统计失败', 'error');
    }
}

function renderOrderStats(s, orders, append = false) {
    const container = document.getElementById('orderStatsContent');
    const paymentLabel = t => t === 'gold' ? '🪙 金币' : '💵 现金';
    const progressColor = p => p >= 100 ? 'var(--neon-cyan)' : p > 0 ? 'var(--neon-pink)' : 'var(--text-light)';

    if (append) {
        // 追加订单卡片
        const ordersContainer = container.querySelector('.orders-list');
        if (ordersContainer) {
            orders.forEach(o => {
                ordersContainer.insertAdjacentHTML('beforeend', `
                    <div class="order-card ${o.status === 'completed' ? 'order-completed' : ''}" data-id="${o.id}">
                        <div class="order-header">
                            <div class="order-header-left">
                                <strong class="order-customer">${o.customer_name}</strong>
                                <span class="order-qty">共 ${fmtQty(o.total_quantity)}</span>
                                <span class="order-payment">${paymentLabel(o.payment_type)}</span>
                                ${o.status === 'completed'
                                    ? '<span class="order-status order-status-done">✅ 已完成</span>'
                                    : o.status === 'queued'
                                        ? '<span class="order-status order-status-queued">📋 排单中</span>'
                                        : '<span class="order-status order-status-pending">⏳ 进行中</span>'}
                            </div>
                            <div class="order-header-right">
                                <div class="progress-cell">
                                    <div class="progress-bar-bg">
                                        <div class="progress-bar-fill" style="width:${o.progress}%;background:${progressColor(o.progress)}"></div>
                                    </div>
                                    <span style="font-size:12px;color:${progressColor(o.progress)}">${o.progress}%</span>
                                </div>
                            </div>
                        </div>
                        ${o.note ? `<div class="order-note">📝 ${o.note}</div>` : ''}
                        <div id="progressDetail${o.id}" class="progress-detail" style="display:none">
                            <div class="order-items-table">
                                <table>
                                    <thead><tr><th>菜品</th><th>总量</th><th>已交付</th><th>进度</th></tr></thead>
                                    <tbody>
                                        ${o.items.map(item => `
                                            <tr>
                                                <td>${item.dish_name}</td>
                                                <td>${fmtQty(item.quantity)}</td>
                                                <td>${fmtQty(item.delivered_qty)}</td>
                                                <td style="color:${progressColor(item.progress)}">${item.progress}%</td>
                                            </tr>
                                        `).join('')}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                `);
            });
        }
        return;
    }

    container.innerHTML = `
        <div class="stats-detail">
            <div class="detail-card">
                <div class="label">总订单</div>
                <div class="value" style="color:var(--neon-cyan)">${s.total}</div>
                <div class="sub">排单中 ${s.queued} / 进行中 ${s.in_progress} / 已完成 ${s.completed}</div>
            </div>
            <div class="detail-card">
                <div class="label">总菜品量</div>
                <div class="value">${fmtQty(s.total_quantity)}</div>
                <div class="sub">已交付 ${fmtQty(s.total_delivered)}</div>
            </div>
            <div class="detail-card">
                <div class="label">整体进度</div>
                <div class="value" style="color:${s.overall_progress >= 100 ? 'var(--neon-cyan)' : 'var(--neon-pink)'}">${s.overall_progress}%</div>
                <div class="sub">交付率</div>
            </div>
            <div class="detail-card">
                <div class="label">🪙 金币订单</div>
                <div class="value">${s.gold.count}</div>
                <div class="sub">${fmtQty(s.gold.quantity)}</div>
            </div>
            <div class="detail-card">
                <div class="label">💵 现金订单</div>
                <div class="value">${s.cash.count}</div>
                <div class="sub">${fmtQty(s.cash.quantity)}</div>
            </div>
            ${s.last_update_time ? `<div class="detail-card">
                <div class="label">最后更新</div>
                <div class="value" style="font-size:16px;color:var(--neon-cyan)">${s.last_update_time}</div>
                <div class="sub">最新订单时间</div>
            </div>` : ''}
        </div>

        <h3 style="margin:20px 0 15px">📋 订单列表</h3>
        <div class="orders-list">
            ${orders.length === 0
                ? '<div class="empty-state"><div class="icon">📝</div><p>暂无订单</p></div>'
                : orders.map(o => `
                    <div class="order-card ${o.status === 'completed' ? 'order-completed' : ''}" data-id="${o.id}">
                        <div class="order-header">
                            <div class="order-header-left">
                                <strong class="order-customer">${o.customer_name}</strong>
                                <span class="order-qty">共 ${fmtQty(o.total_quantity)}</span>
                                <span class="order-payment">${paymentLabel(o.payment_type)}</span>
                                ${o.status === 'completed'
                                    ? '<span class="order-status order-status-done">✅ 已完成</span>'
                                    : o.status === 'queued'
                                        ? '<span class="order-status order-status-queued">📋 排单中</span>'
                                        : '<span class="order-status order-status-pending">⏳ 进行中</span>'}
                            </div>
                            <div class="order-header-right">
                                <div class="progress-cell">
                                    <div class="progress-bar-bg">
                                        <div class="progress-bar-fill" style="width:${o.progress}%;background:${progressColor(o.progress)}"></div>
                                    </div>
                                    <span style="font-size:12px;color:${progressColor(o.progress)}">${o.progress}%</span>
                                </div>
                            </div>
                        </div>
                        ${o.note ? `<div class="order-note">📝 ${o.note}</div>` : ''}
                        <div id="progressDetail${o.id}" class="progress-detail" style="display:none">
                            <div class="order-items-table">
                                <table>
                                    <thead><tr><th>菜品</th><th>总量</th><th>已交付</th><th>进度</th></tr></thead>
                                    <tbody>
                                        ${o.items.map(item => `
                                            <tr>
                                                <td>${item.dish_name}</td>
                                                <td>${fmtQty(item.quantity)}</td>
                                                <td>${fmtQty(item.delivered_qty)}</td>
                                                <td style="color:${progressColor(item.progress)}">${item.progress}%</td>
                                            </tr>
                                        `).join('')}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                `).join('')}
        </div>
    `;
}
