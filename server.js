const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const bcrypt = require('bcryptjs');
const cookieSession = require('cookie-session');
const fs = require('fs');
const path = require('path');
const storage = require('./lib/storage');

const app = express();
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
const sessionSecret = process.env.SESSION_SECRET || 'St_Seat_Secret_2024xyz';

if (isProduction) {
    app.set('trust proxy', 1);
}

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
if (fs.existsSync(path.join(__dirname, 'uploads'))) {
    app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
}
app.use(cookieSession({
    name: 'st_seat_session',
    keys: [sessionSecret],
    maxAge: 24 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction
}));

// Initialize default admin lazily if not exists
let initPromise = null;
async function ensureAdminInitialized() {
    if (!initPromise) {
        initPromise = (async () => {
            let users = await storage.readJSON('users.json');
            if (!Array.isArray(users) || users.length === 0 || users[0].password === '$2a$10$defaultHashPlaceholder') {
                const hashedPassword = await bcrypt.hash('Hany81', 10);
                users = [{ username: '281012006649', password: hashedPassword }];
                await storage.writeJSON('users.json', users);
                console.log('Default admin created');
            }
        })().catch(err => {
            initPromise = null;
            throw err;
        });
    }
    return initPromise;
}

// Auth middleware
function requireAuth(req, res, next) {
    if (req.session && req.session.isAuthenticated) {
        return next();
    }
    res.status(401).json({ error: 'غير مصرح' });
}

// Multer config (memory storage for Vercel Serverless compatibility)
const logoUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp'];
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowed.includes(ext)) cb(null, true);
        else cb(new Error('نوع ملف غير مدعوم'));
    }
});

const excelUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowed = ['.xlsx', '.xls', '.csv'];
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowed.includes(ext)) cb(null, true);
        else cb(new Error('يرجى رفع ملف Excel أو CSV'));
    }
});

// ============== PUBLIC API ==============

// Health check
app.get('/api/health', async (req, res) => {
    try {
        await ensureAdminInitialized();
        const students = await storage.readJSON('students.json');
        res.json({
            ok: true,
            storage: storage.hasRedis ? 'redis' : 'local-json',
            studentsCount: Array.isArray(students) ? students.length : 0
        });
    } catch (err) {
        console.error('Health check error:', err);
        res.status(500).json({ ok: false, error: 'Database connection error' });
    }
});

// Get logo (from storage or default static logo)
app.get('/api/logo', async (req, res) => {
    try {
        const logo = await storage.getLogo();
        if (logo && logo.data) {
            const buffer = Buffer.from(logo.data, 'base64');
            res.set('Content-Type', logo.contentType || 'image/jpeg');
            res.set('Cache-Control', 'public, max-age=300');
            return res.send(buffer);
        }
        return res.sendFile(path.join(__dirname, 'public', 'images', 'logo.jpeg'));
    } catch (err) {
        console.error('Logo error:', err);
        return res.sendFile(path.join(__dirname, 'public', 'images', 'logo.jpeg'));
    }
});

// Get settings
app.get('/api/settings', async (req, res) => {
    try {
        const settings = await storage.readJSON('settings.json');
        res.json(settings);
    } catch (err) {
        console.error('Settings read error:', err);
        res.status(500).json({ error: 'خطأ في قراءة الإعدادات' });
    }
});

// Search students
app.get('/api/search', async (req, res) => {
    try {
        const query = (req.query.q || '').trim();
        if (!query) return res.json([]);

        const students = await storage.readJSON('students.json');
        const results = students.filter(s =>
            s.civilId === query || s.seatNumber === query
        );
        res.json(results);
    } catch (err) {
        console.error('Search error:', err);
        res.status(500).json({ error: 'خطأ في البحث' });
    }
});

// ============== AUTH API ==============

// Login
app.post('/api/login', async (req, res) => {
    try {
        await ensureAdminInitialized();
        const { username, password } = req.body;
        const users = await storage.readJSON('users.json');
        const user = users.find(u => u.username === username);

        if (!user) return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });

        const valid = await bcrypt.compare(password, user.password);
        if (!valid) return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });

        req.session.isAuthenticated = true;
        req.session.username = username;
        res.json({ success: true });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء تسجيل الدخول' });
    }
});

// Logout
app.post('/api/logout', (req, res) => {
    req.session = null;
    res.json({ success: true });
});

// Check auth status
app.get('/api/auth-status', (req, res) => {
    res.json({ isAuthenticated: !!(req.session && req.session.isAuthenticated), username: req.session?.username });
});

// ============== ADMIN API ==============

// Create user
app.post('/api/admin/create-user', requireAuth, async (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) return res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور' });
        if (password.length < 4) return res.status(400).json({ error: 'كلمة المرور يجب أن تكون 4 أحرف على الأقل' });

        let users = await storage.readJSON('users.json');
        if (users.find(u => u.username === username)) {
            return res.status(400).json({ error: 'اسم المستخدم موجود بالفعل' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        users.push({ username, password: hashedPassword });
        await storage.writeJSON('users.json', users);
        res.json({ success: true, message: 'تم إنشاء الحساب بنجاح' });
    } catch (err) {
        console.error('Create user error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء إنشاء الحساب' });
    }
});

// Change password
app.post('/api/admin/change-password', requireAuth, async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        if (!currentPassword || !newPassword) return res.status(400).json({ error: 'يرجى إدخال كلمة المرور الحالية والجديدة' });
        if (newPassword.length < 4) return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 4 أحرف على الأقل' });

        let users = await storage.readJSON('users.json');
        const userIndex = users.findIndex(u => u.username === req.session.username);
        if (userIndex === -1) return res.status(404).json({ error: 'المستخدم غير موجود' });

        const valid = await bcrypt.compare(currentPassword, users[userIndex].password);
        if (!valid) return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' });

        users[userIndex].password = await bcrypt.hash(newPassword, 10);
        await storage.writeJSON('users.json', users);
        res.json({ success: true, message: 'تم تغيير كلمة المرور بنجاح' });
    } catch (err) {
        console.error('Change password error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء تغيير كلمة المرور' });
    }
});

// Update settings
app.post('/api/admin/settings', requireAuth, async (req, res) => {
    try {
        const { schoolName, pageText, studentInstructions } = req.body;
        let settings = await storage.readJSON('settings.json');
        if (schoolName !== undefined) settings.schoolName = schoolName;
        if (pageText !== undefined) settings.pageText = pageText;
        if (studentInstructions !== undefined) settings.studentInstructions = studentInstructions;
        await storage.writeJSON('settings.json', settings);
        res.json({ success: true, message: 'تم تحديث الإعدادات بنجاح' });
    } catch (err) {
        console.error('Update settings error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء تحديث الإعدادات' });
    }
});

// Upload logo
app.post('/api/admin/upload-logo', requireAuth, logoUpload.single('logo'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'يرجى اختيار ملف' });
        await storage.saveLogo(req.file.buffer, req.file.mimetype);
        let settings = await storage.readJSON('settings.json');
        settings.logoPath = '/api/logo?v=' + Date.now();
        await storage.writeJSON('settings.json', settings);
        res.json({ success: true, message: 'تم رفع الشعار بنجاح', logoPath: settings.logoPath });
    } catch (err) {
        console.error('Upload logo error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء رفع الشعار' });
    }
});

// Upload Excel
app.post('/api/admin/upload-excel', requireAuth, excelUpload.single('excel'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'يرجى اختيار ملف' });

    try {
        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const rawData = XLSX.utils.sheet_to_json(worksheet, { defval: '' });

        if (rawData.length > 0) {
            console.log('Excel columns found:', Object.keys(rawData[0]));
        }

        const fieldKeywords = [
            { field: 'studentName',       keywords: ['اسم', 'الطالب', 'name', 'student'] },
            { field: 'civilId',           keywords: ['مدني', 'المدني', 'civil', 'civilid'] },
            { field: 'seatNumber',        keywords: ['جلوس', 'الجلوس', 'seat'] },
            { field: 'schoolCommittee',   keywords: ['لجنة مدرسة', 'لجنه مدرسة', 'لجنة المدرسة', 'لجنه المدرسه', 'مدرسة', 'مدرسه', 'school'] },
            { field: 'mainCommittee',     keywords: ['رئيسية', 'رئيسيه', 'الرئيسية', 'الرئيسيه', 'main'] },
            { field: 'subCommittee',      keywords: ['فرعية', 'فرعيه', 'الفرعية', 'الفرعيه', 'sub'] },
            { field: 'committeeLocation', keywords: ['مكان', 'موقع', 'location', 'place'] },
        ];

        function mapColumnName(colName) {
            const normalized = colName.trim().replace(/\s+/g, ' ');
            for (const { field, keywords } of fieldKeywords) {
                for (const kw of keywords) {
                    if (normalized === kw) return field;
                }
            }
            for (const { field, keywords } of fieldKeywords) {
                const sortedKw = [...keywords].sort((a, b) => b.length - a.length);
                for (const kw of sortedKw) {
                    if (normalized.includes(kw)) return field;
                }
            }
            return null;
        }

        const columnMapping = {};
        if (rawData.length > 0) {
            for (const colName of Object.keys(rawData[0])) {
                const mapped = mapColumnName(colName);
                if (mapped) {
                    columnMapping[colName] = mapped;
                }
            }
        }

        const students = rawData.map(row => {
            const student = {};
            for (const [key, value] of Object.entries(row)) {
                const mappedField = columnMapping[key];
                if (mappedField) {
                    student[mappedField] = String(value).trim();
                }
            }
            return student;
        }).filter(s => s.studentName || s.civilId || s.seatNumber);

        await storage.writeJSON('students.json', students);
        res.json({ success: true, message: `تم رفع ${students.length} سجل بنجاح`, count: students.length });
    } catch (err) {
        console.error('Excel parse error:', err);
        res.status(500).json({ error: 'خطأ في قراءة ملف Excel' });
    }
});

// Get students count
app.get('/api/admin/students-count', requireAuth, async (req, res) => {
    try {
        const students = await storage.readJSON('students.json');
        res.json({ count: students.length });
    } catch (err) {
        console.error('Count error:', err);
        res.status(500).json({ error: 'خطأ في قراءة البيانات' });
    }
});

// Get all students (with optional search and pagination)
app.get('/api/admin/students', requireAuth, async (req, res) => {
    try {
        const students = await storage.readJSON('students.json');
        const search = (req.query.search || '').trim();
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 25;

        let filtered = students;
        if (search) {
            filtered = students.filter(s =>
                (s.studentName || '').includes(search) ||
                (s.civilId || '').includes(search) ||
                (s.seatNumber || '').includes(search) ||
                (s.schoolCommittee || '').includes(search) ||
                (s.mainCommittee || '').includes(search) ||
                (s.subCommittee || '').includes(search) ||
                (s.committeeLocation || '').includes(search)
            );
        }

        const total = filtered.length;
        const totalPages = Math.ceil(total / limit);
        const start = (page - 1) * limit;
        const paged = filtered.slice(start, start + limit);

        res.json({ students: paged, total, totalPages, page });
    } catch (err) {
        console.error('Students list error:', err);
        res.status(500).json({ error: 'خطأ في قراءة بيانات الطلاب' });
    }
});

// Delete all students
app.delete('/api/admin/students', requireAuth, async (req, res) => {
    try {
        await storage.writeJSON('students.json', []);
        res.json({ success: true, message: 'تم حذف جميع البيانات' });
    } catch (err) {
        console.error('Delete students error:', err);
        res.status(500).json({ error: 'حدث خطأ أثناء حذف البيانات' });
    }
});

// Serve pages
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/about', (req, res) => res.sendFile(path.join(__dirname, 'public', 'about.html')));
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

if (require.main === module) {
    ensureAdminInitialized().then(() => {
        app.listen(PORT, () => {
            console.log(`Server running at http://localhost:${PORT}`);
        });
    }).catch(err => {
        console.error('Failed to initialize server:', err);
        process.exit(1);
    });
}

module.exports = app;
