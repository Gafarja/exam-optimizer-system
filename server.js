require('dotenv').config();
const express = require('express');
const path = require('path');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const formatter = require('./formatter');

const app = express();
const PORT = process.env.PORT || 3000;
const COOKIE_NAME = 'exam_optimizer_session';

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

let activeUserToken = null;
let activeUserProfile = null;

const upload = multer({ storage: multer.memoryStorage() });

function parseSessionCookie(req) {
    const cookieHeader = req.headers.cookie || '';
    const cookies = {};

    for (const part of cookieHeader.split(';')) {
        const [rawKey, ...rawValueParts] = part.split('=');
        const key = rawKey && rawKey.trim();
        if (!key) continue;
        const value = rawValueParts.join('=').trim();
        cookies[key] = value ? decodeURIComponent(value) : '';
    }

    if (!cookies[COOKIE_NAME]) return null;

    try {
        return JSON.parse(cookies[COOKIE_NAME]);
    } catch (error) {
        console.warn('Session cookie parsing failed:', error.message);
        return null;
    }
}

function setSessionUser(res, user) {
    const safeUser = {
        id: user?.id || null,
        email: user?.email || null,
        user_metadata: user?.user_metadata || {}
    };

    res.cookie(COOKIE_NAME, JSON.stringify(safeUser), {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 1000 * 60 * 60 * 24 * 7,
        path: '/'
    });
}

function clearSessionUser(res) {
    res.clearCookie(COOKIE_NAME, { path: '/' });
}

function getCurrentUser(req) {
    return parseSessionCookie(req) || activeUserProfile;
}

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.post('/api/signup', async (req, res) => {
    const { fullname, email, password, role, adminCode } = req.body;
    try {
        let assignedRole = 'teacher';

        if (role === 'officer') {
            const secretPasskey = process.env.ADMIN_SECRET_CODE || 'NobleAdmin2026';
            if (adminCode !== secretPasskey) {
                return res.status(400).send(`
                    <div style="text-align:center; font-family:Arial; margin-top:50px; padding: 20px;">
                        <h2 style="color:red;">Registration Denied</h2>
                        <p>The Admin Secret Passkey you entered is incorrect. Only authorized exam officers can create admin accounts.</p>
                        <a href="/auth.html" style="color:#2563eb; font-weight:bold; text-decoration:none;">Go Back and Try Again</a>
                    </div>
                `);
            }
            assignedRole = 'officer';
        }

        const { error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                data: {
                    full_name: fullname,
                    user_role: assignedRole
                }
            }
        });
        if (error) throw error;

        res.send(`
            <!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Registration Successful</title>
                <style>
                    body {
                        font-family: 'Segoe UI', Arial, sans-serif;
                        background-color: #f4f6f9;
                        margin: 0;
                        display: flex;
                        justify-content: center;
                        align-items: center;
                        min-height: 100vh;
                    }
                    .success-container {
                        background: white;
                        padding: 35px;
                        border-radius: 12px;
                        box-shadow: 0 4px 15px rgba(0,0,0,0.05);
                        max-width: 400px;
                        width: 90%;
                        text-align: center;
                        box-sizing: border-box;
                    }
                    h2 { color: #16a34a; margin-top: 0; margin-bottom: 15px; }
                    p { color: #475569; font-size: 15px; margin-bottom: 25px; line-height: 1.5; }
                    .btn {
                        display: inline-block;
                        width: 100%;
                        padding: 12px;
                        background: #2563eb;
                        color: white;
                        border: none;
                        border-radius: 6px;
                        font-weight: 600;
                        text-decoration: none;
                        font-size: 16px;
                        box-sizing: border-box;
                    }
                    .btn:hover { background: #1d4ed8; }
                </style>
            </head>
            <body>
                <div class="success-container">
                    <h2>Registration Successful!</h2>
                    <p>Your account has been created successfully as an <strong>${assignedRole.toUpperCase()}</strong>. You can now log into your workspace dashboard panel.</p>
                    <a href="/auth.html#login" class="btn">Go to Sign In</a>
                </div>
            </body>
            </html>
        `);
    } catch (err) {
        res.status(400).send(`<p style="color:red; font-family:Arial; text-align:center; margin-top:50px;">Registration Error: ${err.message}</p>`);
    }
});

app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;

        activeUserToken = data.session.access_token;
        activeUserProfile = data.user;
        setSessionUser(res, data.user);

        const role = data.user.user_metadata.user_role;

        if (role === 'teacher') {
            res.redirect('/teacher.html');
        } else if (role === 'officer') {
            res.redirect('/admin.html');
        } else {
            res.send('<h2>Unknown account role context structure detected.</h2>');
        }
    } catch (err) {
        res.status(400).send(`<p style="color:red; font-family:Arial;">Login Error: ${err.message}</p>`);
    }
});

app.post('/api/logout', (req, res) => {
    activeUserToken = null;
    activeUserProfile = null;
    clearSessionUser(res);
    res.json({ success: true, message: 'Logged out successfully.' });
});

function sanitizeFileName(name) {
    return String(name || 'document').replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_.-]/g, '_');
}

app.post('/api/upload-exam', upload.any(), async (req, res) => {
    try {
        const currentUser = getCurrentUser(req);
        if (!currentUser || !currentUser.id) {
            return res.status(401).json({ error: 'Authentication required. Please log in again.' });
        }

        const files = req.files || [];
        let metadataList = [];

        if (req.body.documents) {
            metadataList = JSON.parse(req.body.documents);
        } else if (files.length > 0) {
            metadataList = files.map((file, index) => ({
                subject: req.body[`subject_${index}`] || req.body.subject,
                grade: req.body[`grade_${index}`] || req.body.grade,
                session_year: req.body[`session_year_${index}`] || req.body.session_year,
                term: req.body[`term_${index}`] || req.body.term,
                duration: req.body[`duration_${index}`] || req.body.duration
            }));
        } else if (req.file) {
            metadataList = [{
                subject: req.body.subject,
                grade: req.body.grade,
                session_year: req.body.session_year,
                term: req.body.term,
                duration: req.body.duration
            }];
        }

        if (!files.length) {
            return res.status(400).json({ error: 'No document files uploaded.' });
        }

        if (files.length !== metadataList.length) {
            return res.status(400).json({ error: 'Document metadata does not match uploaded files.' });
        }

        const tId = currentUser.id;
        const tName = currentUser.user_metadata?.full_name || currentUser.email || 'The Noble Standard Teacher';

        const uploadedRecords = [];

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const meta = metadataList[i] || {};
            const { subject, grade, term, session_year, duration } = meta;

            if (!file.originalname || !file.originalname.toLowerCase().endsWith('.docx')) {
                return res.status(400).json({ error: `Invalid file format: ${file.originalname || 'unknown file'}. Only .docx files are allowed.` });
            }

            if (!subject || !grade || !term || !session_year || !duration) {
                return res.status(400).json({ error: `Missing metadata for ${file.originalname}. Please complete class, subject, session, term, and duration.` });
            }

            const storageFileName = `${Date.now()}-${i}-${sanitizeFileName(file.originalname)}`;
            const { error: storageError } = await supabase.storage.from('exams').upload(storageFileName, file.buffer, {
                contentType: file.mimetype,
                upsert: true
            });

            if (storageError) {
                throw new Error('Supabase Storage Upload Error: ' + storageError.message);
            }

            const { error: insertError } = await supabase.from('exams').insert([{
                teacher_id: tId,
                teacher_name: tName,
                subject,
                grade,
                term,
                duration,
                session_year,
                file_path: storageFileName
            }]);

            if (insertError) {
                throw new Error('Supabase Database Insert Error: ' + insertError.message);
            }

            uploadedRecords.push({
                fileName: file.originalname,
                subject,
                grade,
                term,
                session_year,
                duration
            });
        }

        return res.json({
            success: true,
            message: `Successfully uploaded ${uploadedRecords.length} document(s).`,
            uploaded: uploadedRecords
        });
    } catch (err) {
        console.error('Upload Pipeline Error:', err);
        return res.status(500).json({ error: err.message || 'Unexpected upload failure.' });
    }
});

app.get('/api/teacher-history', async (req, res) => {
    const currentUser = getCurrentUser(req);
    if (!currentUser || !currentUser.id) {
        return res.json([]);
    }

    try {
        const { data, error } = await supabase
            .from('exams')
            .select('*')
            .eq('teacher_id', currentUser.id)
            .order('created_at', { ascending: false });

        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const fetchAllExams = async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('exams')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) throw error;
        res.json(data || []);
    } catch (err) {
        console.error('Dashboard fetch error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
};

app.get('/api/submissions', fetchAllExams);
app.get('/api/exams', fetchAllExams);
app.get('/api/admin/exams', fetchAllExams);
app.get('/api/admin-logs', fetchAllExams);

app.post('/api/delete-exam', async (req, res) => {
    const { examId } = req.body;
    const currentUser = getCurrentUser(req);

    if (!currentUser || !currentUser.id) {
        return res.status(401).json({ success: false, error: 'Unauthorized access profile.' });
    }

    try {
        const { data: examData, error: fetchError } = await supabase
            .from('exams')
            .select('file_path, teacher_id')
            .eq('id', examId)
            .single();

        if (fetchError || !examData) throw new Error('Submission record not found.');

        const userRole = currentUser?.user_metadata?.user_role;
        if (examData.teacher_id !== currentUser.id && userRole !== 'officer') {
            return res.status(430).json({ success: false, error: 'Permission denied.' });
        }

        await supabase.storage.from('exams').remove([examData.file_path]);

        const { error: deleteError } = await supabase
            .from('exams')
            .delete()
            .eq('id', examId);

        if (deleteError) throw deleteError;

        res.json({ success: true, message: 'Submission deleted cleanly.' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/admin/delete-exam', async (req, res) => {
    const { examId } = req.body;
    try {
        const { data: examData, error: fetchError } = await supabase
            .from('exams')
            .select('file_path')
            .eq('id', examId)
            .single();

        if (examData && examData.file_path) {
            await supabase.storage.from('exams').remove([examData.file_path]);
        }

        const { error: deleteError } = await supabase
            .from('exams')
            .delete()
            .eq('id', examId);

        if (deleteError) throw deleteError;

        res.json({ success: true, message: 'Exam paper deleted successfully from admin queue.' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/download/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const { data: exam, error } = await supabase
            .from('exams')
            .select('*')
            .eq('id', id)
            .single();

        if (error || !exam) {
            return res.status(404).send('Exam submission record not found in the database.');
        }

        const { data: fileBlob, error: downloadError } = await supabase.storage
            .from('exams')
            .download(exam.file_path);

        if (downloadError || !fileBlob) {
            return res.status(404).send('Original Word document file no longer exists in Supabase storage.');
        }

        const arrayBuffer = await fileBlob.arrayBuffer();
        const fileBuffer = Buffer.from(arrayBuffer);

        const rawText = await formatter.extractTextFromDocxBuffer(fileBuffer);
        const auditResults = formatter.optimizeExamText(rawText);
        const htmlOutput = formatter.generatePrintTemplate(
            {
                subject: exam.subject,
                grade: exam.grade,
                term: exam.term,
                session_year: exam.session_year,
                duration: exam.duration
            },
            auditResults
        );

        res.send(htmlOutput);
    } catch (err) {
        console.error('Optimization pipeline error:', err);
        res.status(500).send(`Error processing exam document: ${err.message}`);
    }
});

app.post('/api/admin/bulk-download', async (req, res) => {
    const { examIds } = req.body;
    if (!examIds || !Array.isArray(examIds) || examIds.length === 0) {
        return res.status(400).send('No exam IDs provided for bulk download.');
    }

    try {
        let combinedHtml = `<!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <title>Bulk Exam Print Queue</title>
                <style>
                    body { font-family: 'Times New Roman', Times, serif; margin: 0; padding: 0; background: #fff; color: #000; }
                    .exam-page { page-break-after: always; padding: 40px; }
                    @media print {
                        body { background: none; }
                        .no-print { display: none; }
                    }
                </style>
            </head>
            <body>`;

        for (const id of examIds) {
            const { data: exam, error } = await supabase
                .from('exams')
                .select('*')
                .eq('id', id)
                .single();

            if (error || !exam) continue;

            const { data: fileBlob, error: downloadError } = await supabase.storage
                .from('exams')
                .download(exam.file_path);

            if (downloadError || !fileBlob) continue;

            const arrayBuffer = await fileBlob.arrayBuffer();
            const fileBuffer = Buffer.from(arrayBuffer);
            const rawText = await formatter.extractTextFromDocxBuffer(fileBuffer);
            const auditResults = formatter.optimizeExamText(rawText);
            const singleHtml = formatter.generatePrintTemplate({
                subject: exam.subject,
                grade: exam.grade,
                term: exam.term,
                session_year: exam.session_year,
                duration: exam.duration
            }, auditResults);

            combinedHtml += `<div class="exam-page">${singleHtml}</div>`;
        }

        combinedHtml += `</body></html>`;
        res.send(combinedHtml);
    } catch (err) {
        console.error('Bulk download error:', err);
        res.status(500).send(`Bulk download processing error: ${err.message}`);
    }
});

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
