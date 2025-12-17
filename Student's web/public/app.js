// app.js

// Replace with your Firebase config
const firebaseConfig = {
    apiKey: "AIzaSyCfG4-kyhBtznBuJQSqSgUZv6m9qN0KBt0",
    authDomain: "web-ui-35374.firebaseapp.com",
    projectId: "web-ui-35374",
    storageBucket: "web-ui-35374.firebasestorage.app",
    messagingSenderId: "844626343962",
    appId: "1:844626343962:web:bb10bd40bfa6fa05b739a3",
    measurementId: "G-CMV24VC7MJ"
};

let auth;
let db;
let firebaseAvailable = true;
let storage;
try {
    if (typeof firebase === 'undefined') throw new Error('Firebase SDK not loaded');
    const app = firebase.initializeApp(firebaseConfig);
    auth = firebase.auth();
    db = firebase.firestore();
    // Storage (avatars) - compat SDK
    try { storage = firebase.storage(); } catch (e) { console.warn('Firebase Storage not available', e); storage = null; }
} catch (err) {
    console.error('Firebase initialization failed:', err);
    firebaseAvailable = false;
    // Provide minimal fallbacks so the rest of the app can load without throwing.
    auth = {
        onAuthStateChanged: (cb) => cb(null),
        signInWithEmailAndPassword: () => Promise.reject(new Error('Firebase not available')),
        createUserWithEmailAndPassword: () => Promise.reject(new Error('Firebase not available')),
        signOut: () => Promise.resolve()
    };
    const fakeCollection = () => ({
        get: () => Promise.resolve({ empty: true, docs: [], forEach: (cb) => {} }),
        where: () => ({ get: () => Promise.resolve({ empty: true, docs: [], forEach: (cb) => {} }) }),
        doc: () => ({
            get: () => Promise.resolve({ exists: false, data: () => ({}) }),
            update: () => Promise.resolve(),
            delete: () => Promise.resolve()
        }),
        add: () => Promise.resolve()
    });
    db = { collection: fakeCollection };
}

// Ensure teacherLogin is accessible on the global window immediately after declaration
try { if (typeof window !== 'undefined') window.teacherLogin = teacherLogin; } catch (e) { /* ignore */ }

// Global variables
let currentUser = null; // Teacher user
let currentStudent = null;
let words = [];
let reviewPile = [];
let gameWords = []; // runtime working copy so teacher master words are not modified by gameplay
let scores = {}; // For leaderboard
let currentWordIndex = 0;
let attempts = 0;
let correctCount = 0;
let startTime = null;
let currentEditingStudentId = null;
let allWordsPool = []; // flattened list of all words for distractors
let sessionTotal = 0; // snapshot of total words for current session
// Ephemeral storage for a pending auth attempt when network fails (kept in memory only)
let pendingAuthAttempt = null; // { email, password, attempts }

// Review item shape: { word: string, nextReview: number }

// Text-to-Speech voice selection and priming
let chosenVoice = null;
let voicesLoaded = false;
function loadVoices() {
    return new Promise(resolve => {
        const tryGet = () => {
            const vs = speechSynthesis.getVoices();
            if (vs && vs.length > 0) {
                voicesLoaded = true;
                // Prefer British English voices
                chosenVoice = vs.find(v => /en-?GB|british|uk/i.test(v.lang + ' ' + v.name)) || vs.find(v => /en-?GB/i.test(v.lang)) || vs.find(v => /english/i.test(v.lang));
                // prefer British & child-like voices if available
                // prefer voices that indicate British English and child-like names/providers
                const preferred = ['child','kid','young','british','uk','en-gb','keira','serena','samantha','alison','olivia','google'];
                chosenVoice = vs.find(v => preferred.some(p => (v.lang + ' ' + v.name).toLowerCase().includes(p)))
                    || vs.find(v => /en-?GB|british|uk/i.test(v.lang + ' ' + v.name))
                    || vs.find(v => /english/i.test(v.lang))
                    || vs[0];
                resolve(chosenVoice);
            } else {
                // wait for onvoiceschanged
                window.speechSynthesis.onvoiceschanged = () => {
                    const vs2 = speechSynthesis.getVoices();
                    voicesLoaded = true;
                    const preferred = ['child','kid','young','british','uk','en-gb','keira','serena','samantha','alison','olivia','google'];
                    chosenVoice = vs2.find(v => preferred.some(p => (v.lang + ' ' + v.name).toLowerCase().includes(p)))
                        || vs2.find(v => /en-?GB|british|uk/i.test(v.lang + ' ' + v.name))
                        || vs2[0];
                    resolve(chosenVoice);
                };
                // fallback resolve after small timeout
                setTimeout(() => resolve(chosenVoice), 1200);
            }
        };
        tryGet();
    });
}

// Some browsers delay first speak; prime by speaking a short silent utterance on user gesture or load
function primeTTS() {
    try {
        const u = new SpeechSynthesisUtterance('');
        if (chosenVoice) u.voice = chosenVoice;
        u.volume = 0; u.rate = 1; u.pitch = 1;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
    } catch (e) { console.warn('TTS prime failed', e); }



function ensureTTSSession() {
    // Load voices & prime if not yet
    if (!voicesLoaded) {
        loadVoices().then(() => primeTTS()).catch(() => {});
    }
}
// Auth State Listener
auth.onAuthStateChanged(user => {
    currentUser = user;
    // Always show the login page first. Do not auto-navigate teachers to dashboard on page load.
    showPage('teacher-login');
});

// Show specific Teacher Tab
function showTeacherTab(tab) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    const btn = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
    if (btn) btn.classList.add('active');
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
    const panel = document.getElementById(`tab-${tab}`);
    if (panel) panel.classList.remove('hidden');
    // set aria-selected for accessibility
    document.querySelectorAll('.tab-btn').forEach(b => b.setAttribute('aria-selected', 'false'));
    if (btn) btn.setAttribute('aria-selected', 'true');
    // extra quick work
    if (tab === 'students') loadStudents();
    if (tab === 'leaderboard') loadLeaderboard(true);
    if (tab === 'results') loadResults();
}

// Helper to update global allWordsPool from snapshot
function updateAllWordsPoolFromSnapshot(snapshot) {
    const pool = [];
    snapshot.forEach(doc => {
        const d = doc.data();
        const arr = d.words || [];
        arr.forEach(w => { if (w && typeof w === 'string') pool.push(w); });
        // include review words whether string or object
        const rv = d.review || [];
        rv.forEach(r => {
            if (!r) return;
            if (typeof r === 'string') pool.push(r);
            else if (r.word) pool.push(r.word);
        });
    });
    allWordsPool = Array.from(new Set(pool.map(w => w.trim()).filter(Boolean)));
}

// Show/Hide Pages
function showPage(pageId) {
    document.querySelectorAll('.page').forEach(page => page.classList.add('hidden'));
    document.getElementById(pageId).classList.remove('hidden');
    // Manage global back button visibility
    const globalBack = document.getElementById('global-back');
    if (globalBack) {
        // Hide on teacher dashboard and login; show on student/game/profile pages
        if (pageId === 'teacher-dashboard' || pageId === 'teacher-login' || pageId === 'student-start') {
            globalBack.classList.add('hidden');
            globalBack.setAttribute('aria-hidden','true');
        } else {
            globalBack.classList.remove('hidden');
            globalBack.setAttribute('aria-hidden','false');
        }
    }
    // Move keyboard focus to the main heading or first focusable control in the page for accessibility
    try {
        const page = document.getElementById(pageId);
        if (page) {
            const toFocus = page.querySelector('h1,h2,button,input,select,textarea,a');
            if (toFocus) toFocus.focus();
        }
    } catch (e) { /* ignore focus errors */ }
}

// Simple email validator
function validateEmail(email) {
    if (!email) return false;
    // Basic RFC-like email check
    const re = /^(([^<>()[\]\\.,;:\s@\"]+(\.[^<>()[\]\\.,;:\s@\"]+)*)|(".+"))@(([^<>()[\]\\.,;:\s@\"]+\.)+[^<>()[\]\\.,;:\s@\"]{2,})$/i;
    return re.test(String(email).toLowerCase());
}

// Teacher Login
async function teacherLogin() {
    const emailEl = document.getElementById('teacher-email');
    const pwdEl = document.getElementById('teacher-password');
    const email = emailEl ? emailEl.value.trim() : '';
    const password = pwdEl ? pwdEl.value : '';
    const errEl = document.getElementById('login-error');
    if (!validateEmail(email)) {
        if (errEl) errEl.textContent = 'Please enter a valid email address.';
        return;
    }
    if (!password || password.length < 6) {
        if (errEl) errEl.textContent = 'Please enter a password (min 6 characters).';
        return;
    }
    if (!firebaseAvailable) {
        if (errEl) errEl.textContent = 'Firebase not available. Cannot sign in.';
        return;
    }
    // Use retry-aware sign-in. Keep a short-lived pending attempt for automatic retry on reconnect.
    pendingAuthAttempt = { email, password, attempts: 0 };
    try {
        const res = await authSignInWithRetry(email, password);
        // successful sign-in: clear pending and show dashboard
        pendingAuthAttempt = null;
        currentUser = res && res.user ? res.user : auth.currentUser;
        showPage('teacher-dashboard');
        await loadStudents();
        await loadLeaderboard(true);
        showTeacherTab('overview');
    } catch (err) {
        if (err && (err.code === 'auth/network-request-failed' || /network/i.test(err.message || ''))) {
            if (errEl) errEl.innerHTML = 'Network error — will retry automatically when online. <em>Please keep this page open.</em>';
            return;
        }
        if (errEl) errEl.textContent = err.message || String(err);
    }
}

// Sign-in with retries and offline detection
async function authSignInWithRetry(email, password, maxAttempts = 3) {
    maxAttempts = Math.max(maxAttempts, 5);
    const errEl = document.getElementById('login-error');
    let attempt = 0;
    let lastErr = null;
    while (attempt < maxAttempts) {
        attempt++;
        try {
            if (!navigator.onLine) throw { code: 'offline', message: 'Device offline. Check your network connection.' };
            const res = await auth.signInWithEmailAndPassword(email, password);
            // success - clear pending
            if (pendingAuthAttempt && pendingAuthAttempt.email === email) pendingAuthAttempt = null;
            return res;
        } catch (err) {
            lastErr = err;
            if (err && (err.code === 'auth/network-request-failed' || /network/i.test(err.message || ''))) {
                if (!navigator.onLine) {
                    if (errEl) errEl.textContent = 'You appear offline. Please check your connection and try again.';
                    throw err;
                }
                // exponential backoff with increasing messaging
                const wait = 500 * Math.pow(2, attempt - 1);
                if (errEl) errEl.textContent = `Network problem — retrying (${attempt}/${maxAttempts})...`;
                await new Promise(r => setTimeout(r, wait));
                continue; // retry
            } else {
                // non-network error — bubble up
                throw err;
            }
        }
    }
    if (errEl) errEl.textContent = lastErr && lastErr.message ? lastErr.message : 'Sign-in failed after retries';
    throw lastErr || new Error('Sign-in failed after retries');
}

// Automatically retry pending auth when connection is restored
window.addEventListener('online', async () => {
    if (pendingAuthAttempt && pendingAuthAttempt.email && pendingAuthAttempt.password) {
        const errEl = document.getElementById('login-error');
        try {
            if (errEl) errEl.textContent = 'Connection restored — retrying sign-in...';
            pendingAuthAttempt.attempts = (pendingAuthAttempt.attempts || 0) + 1;
            await authSignInWithRetry(pendingAuthAttempt.email, pendingAuthAttempt.password, 4);
            if (errEl) errEl.textContent = '';
            pendingAuthAttempt = null;
        } catch (e) {
            if (errEl) errEl.textContent = 'Automatic sign-in retry failed. Please try signing in again.';
            // keep pendingAuthAttempt for manual retry by user for a short time
            setTimeout(() => { pendingAuthAttempt = null; }, 5 * 60 * 1000);
        }
    }
});

// Teacher Signup (for initial setup)
function teacherSignup() {
    // Sign-up is disabled in this deployment. Teachers should be pre-provisioned.
    const errEl = document.getElementById('login-error');
    if (errEl) errEl.textContent = 'Sign up is disabled. Please contact the site administrator.';
    return;
}

// Logout
function logout() {
    auth.signOut();
}

// Load Students for Teacher
async function loadStudents() {
    const snapshot = await db.collection('students').get();
    // Update student datalist for quick selection on student start
    const datalist = document.getElementById('student-names');
    if (datalist) {
        datalist.innerHTML = '';
        snapshot.forEach(doc => {
            const option = document.createElement('option');
            option.value = doc.data().name;
            datalist.appendChild(option);
        });
    }
    // If teacher dashboard visible, refresh student grid
    renderStudentsGridFromSnapshot(snapshot);
    // update allWordsPool for distractors
    updateAllWordsPoolFromSnapshot(snapshot);
}

function renderStudentsGridFromSnapshot(snapshot) {
    const grid = document.getElementById('students-grid');
    if (!grid) return;
    grid.innerHTML = '';
    snapshot.forEach(doc => {
        const data = doc.data();
        const card = document.createElement('div');
        card.className = 'card student-card';

        const left = document.createElement('div');
        left.className = 'student-left';
        const img = document.createElement('img');
        img.className = 'avatar';
        img.src = data.avatar || '';
        img.alt = data.name || 'avatar';
        left.appendChild(img);

        const middle = document.createElement('div');
        middle.className = 'student-middle';
        const nm = document.createElement('div');
        nm.className = 'student-name';
        nm.textContent = data.name || 'Unnamed';
        const meta = document.createElement('div');
        meta.className = 'student-meta muted';
        meta.textContent = `Words: ${((data.words||[]).length)}`;
        middle.appendChild(nm);
        middle.appendChild(meta);

        const actions = document.createElement('div');
        actions.className = 'student-actions';
        const viewBtn = document.createElement('button');
        viewBtn.className = 'btn ghost';
        viewBtn.textContent = 'View';
        viewBtn.onclick = () => openStudentProfile(doc.id);

        const editBtn = document.createElement('button');
        editBtn.className = 'btn';
        editBtn.textContent = 'Edit';
        editBtn.onclick = () => openEditModal(doc.id, data.name);
        editBtn.setAttribute('aria-label', `Edit ${data.name} profile`);

        const delBtn = document.createElement('button');
        delBtn.className = 'btn secondary';
        delBtn.textContent = 'Delete';
        delBtn.onclick = async () => {
            if (confirm(`Delete student ${data.name}?`)) {
                await db.collection('students').doc(doc.id).delete();
                await loadStudents();
            }
        };
        delBtn.setAttribute('aria-label', `Delete ${data.name}`);
        viewBtn.setAttribute('aria-label', `View ${data.name} profile`);

        actions.appendChild(viewBtn);
        actions.appendChild(editBtn);
        actions.appendChild(delBtn);

        card.appendChild(left);
        card.appendChild(middle);
        card.appendChild(actions);
        grid.appendChild(card);
    });
    // Update overview leaderboard snapshot
    const overview = document.getElementById('overview-leaderboard');
    if (overview) {
        overview.innerHTML = '';
        let idx = 0;
        snapshot.forEach(doc => {
            const li = document.createElement('li');
            li.textContent = `${doc.data().name} — ${Number(doc.data().score||0).toFixed(2)}%`;
            overview.appendChild(li);
            idx++;
            if (idx>=5) return;
        });
    }
}
}

// Add Student
async function addStudent() {
    const name = document.getElementById('student-name').value.trim();
    if (name) {
        await db.collection('students').add({ name, words: [], review: [], score: 0 });
        document.getElementById('student-name').value = '';
        await loadStudents();
    }
}

// Open Edit Words Modal
async function openEditModal(studentId, name) {
    currentEditingStudentId = studentId;
    document.getElementById('edit-student-name').textContent = name;
    db.collection('students').doc(studentId).get().then(doc => {
        const data = doc.exists ? doc.data() : {};
        document.getElementById('edit-avatar-url').value = data.avatar || '';
        document.getElementById('avatar-preview').src = data.avatar || '';
        document.getElementById('edit-words').value = (data.words||[]).join('\n');
        document.getElementById('edit-student-modal').classList.remove('hidden');
    }).catch(err => console.error(err));
}

// Close Modal
function closeModal() {
    document.getElementById('edit-student-modal').classList.add('hidden');
    currentEditingStudentId = null;
}

// Save Words
async function saveWords() {
    // preserved for backward compatibility; redirect to new saveStudentEdits
    return saveStudentEdits();
}

async function saveStudentEdits() {
    if (!currentEditingStudentId) return;
    const avatarUrl = document.getElementById('edit-avatar-url').value.trim();
    const wordsText = document.getElementById('edit-words').value || '';
    const newWords = wordsText.split('\n').map(w => w.trim()).filter(Boolean);
    // If a file was selected, read it as dataURL and store as avatar
    const fileInput = document.getElementById('edit-avatar-file');
    try {
        let finalAvatar = avatarUrl || '';
        if (fileInput && fileInput.files && fileInput.files[0]) {
            const file = fileInput.files[0];
            if (storage) {
                // upload to Firebase Storage
                const path = `avatars/${currentEditingStudentId}/${Date.now()}_${file.name}`;
                const ref = storage.ref().child(path);
                const snapshot = await ref.put(file);
                finalAvatar = await snapshot.ref.getDownloadURL();
            } else {
                // fallback to storing dataURL in Firestore if storage not available
                finalAvatar = await readFileAsDataURL(file);
            }
        }
        await db.collection('students').doc(currentEditingStudentId).update({ avatar: finalAvatar || '', words: newWords, review: [] });
    } catch (e) {
        console.error('Failed to save student edits', e);
        // best-effort fallback: write fields without avatar
        await db.collection('students').doc(currentEditingStudentId).update({ words: newWords, review: [] });
    }
    closeModal();
    await loadStudents();
}

function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

// Upload Words File
function uploadWords() {
    const file = document.getElementById('words-upload').files[0];
    if (file) {
        const reader = new FileReader();
        reader.onload = e => {
            document.getElementById('edit-words').value = e.target.result;
        };
        reader.readAsText(file);
    }
}

// Teacher file upload handler (uploads stored as records in 'uploads' collection)
async function teacherUploadFile() {
    const fileInput = document.getElementById('teacher-file-input');
    const title = document.getElementById('upload-title').value.trim();
    const status = document.getElementById('upload-status');
    if (!fileInput || !fileInput.files[0]) { if (status) status.textContent = 'Pick a file first.'; return; }
    const file = fileInput.files[0];
    status.textContent = 'Reading file...';
    try {
        const dataUrl = await readFileAsDataURL(file);
        await db.collection('uploads').add({ title, filename: file.name, type: file.type, data: dataUrl, createdAt: Date.now(), uploadedBy: currentUser ? currentUser.uid : 'unknown' });
        status.textContent = 'Upload saved.';
        loadRecentUploads();
    } catch (err) {
        console.error(err);
        status.textContent = 'Upload failed.';
    }
}

async function loadRecentUploads() {
    const ul = document.getElementById('uploads-list');
    if (!ul) return;
    const snapshot = await db.collection('uploads').orderBy('createdAt', 'desc').limit(10).get();
    ul.innerHTML = '';
    snapshot.forEach(doc => {
        const li = document.createElement('li');
        const d = doc.data();
        li.textContent = `${d.title || d.filename} — ${new Date(d.createdAt).toLocaleString()}`;
        ul.appendChild(li);
    });
    const pending = document.getElementById('pending-uploads');
    if (pending) pending.textContent = snapshot.empty ? 'No uploads yet' : `${snapshot.size} recent uploads`;
}

// Open a student's profile (read-only for students)
async function openStudentProfile(studentId) {
    const doc = await db.collection('students').doc(studentId).get();
    if (!doc.exists) return;
    const d = doc.data();
    document.getElementById('profile-avatar').src = d.avatar || '';
    document.getElementById('profile-name').textContent = d.name || '';
    document.getElementById('profile-score').textContent = `Score: ${Number(d.score||0).toFixed(2)}%`;
    document.getElementById('profile-words-count').textContent = `Words: ${(d.words||[]).length}`;
    // set currentStudent so Start Game uses it
    currentStudent = { id: studentId, name: d.name };
    showPage('student-profile');
}

function startGameFromProfile() {
    // ensure currentStudent is populated
    if (!currentStudent) return;
    // load words for this student and start
    db.collection('students').doc(currentStudent.id).get().then(doc => {
        const data = doc.exists ? doc.data() : {};
        words = data.words || [];
        // normalize review into objects {word, nextReview}
        const rawReview = data.review || [];
        reviewPile = rawReview.map(r => (typeof r === 'string') ? { word: r, nextReview: 0 } : (r.word ? r : null)).filter(Boolean);
        // create runtime working copy so we don't mutate teacher's master list
        gameWords = (words || []).slice();
        sessionTotal = gameWords.length + reviewPile.length;
        showPage('game-page');
        startTime = Date.now(); attempts = 0; correctCount = 0; currentWordIndex = 0;
        ensureTTSSession();
        loadNextWord();
    });
}

// small utility
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, function(m){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":"&#39;"}[m];}); }

// Student Start: Load Names for Datalist
document.addEventListener('DOMContentLoaded', () => {
    // Do not auto-load students; show login first. Student list will be loaded after explicit teacher login.
    if (!firebaseAvailable) {
        const loginErr = document.getElementById('login-error');
        if (loginErr) loginErr.textContent = 'Firebase SDK failed to load — some features disabled.';
    }
    // Load available voices for TTS (do not prime until a user gesture to avoid deprecation)
    loadVoices().catch(() => {});
    // Network banner handling
    const nb = document.getElementById('network-banner');
    function updateOnlineStatus() {
        if (navigator.onLine) {
            if (nb) nb.classList.add('hidden');
        } else {
            if (nb) nb.classList.remove('hidden');
        }
    }
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    updateOnlineStatus();
    // Make play button respond to pointerdown for faster audio start on touch devices
    const playBtn = document.getElementById('play-audio-btn');
    if (playBtn) {
        playBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); try { playAudio(); } catch(_){} }, {passive:false});
    }
    // keyboard navigation for teacher tabs
    const tabs = document.querySelector('.tabs');
    if (tabs) {
        tabs.addEventListener('keydown', (e) => {
            const focusable = Array.from(tabs.querySelectorAll('.tab-btn'));
            const idx = focusable.indexOf(document.activeElement);
            if (e.key === 'ArrowRight') {
                const next = focusable[(idx + 1) % focusable.length]; next.focus(); next.click(); e.preventDefault();
            } else if (e.key === 'ArrowLeft') {
                const prev = focusable[(idx - 1 + focusable.length) % focusable.length]; prev.focus(); prev.click(); e.preventDefault();
            } else if (e.key === 'Home') { focusable[0].focus(); focusable[0].click(); e.preventDefault(); }
            else if (e.key === 'End') { focusable[focusable.length-1].focus(); focusable[focusable.length-1].click(); e.preventDefault(); }
        });
    }

    // Global back button handling (added to DOM via index.html)
    const globalBack = document.getElementById('global-back');
    if (globalBack) {
        globalBack.addEventListener('click', () => {
            // if student is playing, go back to profile/start
            const visible = Array.from(document.querySelectorAll('.page')).find(p => !p.classList.contains('hidden'));
            const id = visible ? visible.id : null;
            if (id === 'game-page' || id === 'student-results' || id === 'student-profile') {
                backToStart();
            } else if (id && id.startsWith('tab-')) {
                showPage('teacher-dashboard');
            } else {
                showPage('teacher-dashboard');
            }
        });
    }
});

// Start Game

    // Bind teacher sign-in button (avoid relying on inline onclick attributes)
    const signinBtn = document.getElementById('teacher-signin-btn');
    if (signinBtn) signinBtn.addEventListener('click', (e) => { e.preventDefault(); try { teacherLogin(); } catch (err) { console.error('teacherLogin handler error', err); } });
async function startGame() {
    const name = document.getElementById('student-input-name').value.trim();
    if (!name) {
        document.getElementById('student-error').textContent = 'Please enter a name.';
        return;
    }
    const snapshot = await db.collection('students').where('name', '==', name).get();
    if (snapshot.empty) {
        document.getElementById('student-error').textContent = 'Name not found.';
        return;
    }
    const studentDoc = snapshot.docs[0];
    currentStudent = { id: studentDoc.id, name };
    words = studentDoc.data().words || [];
    const rawReview = studentDoc.data().review || [];
    reviewPile = rawReview.map(r => (typeof r === 'string') ? { word: r, nextReview: 0 } : (r.word ? r : null)).filter(Boolean);
    // runtime copy
    gameWords = (words || []).slice();
    sessionTotal = gameWords.length + reviewPile.length;
    if ((words.length + reviewPile.length) === 0) {
        document.getElementById('student-error').textContent = 'No words loaded.';
        return;
    }
    showPage('game-page');
    startTime = Date.now();
    attempts = 0;
    correctCount = 0;
    currentWordIndex = 0;
    ensureTTSSession();
    loadNextWord();
}

// Load Next Word
function loadNextWord() {
    if ((gameWords.length === 0) && reviewPile.length === 0) {
        saveScore();
        showResults();
        return;
    }
    // Prefer review words whose nextReview <= now
    const now = Date.now();
    const eligibleReview = reviewPile.filter(r => r && (r.nextReview || 0) <= now).map(r => r.word);
    const wordList = (eligibleReview.length > 0) ? eligibleReview : gameWords;
    const word = wordList.length > 0 ? wordList[currentWordIndex % wordList.length] : '';
    const clueEl = document.getElementById('game-clue') || document.getElementById('clue');
    if (clueEl) clueEl.textContent = ''; // For picture/clue if added later
    const choices = generateChoices(word);
    const choicesDiv = document.getElementById('choices');
    choicesDiv.innerHTML = '';
    choices.forEach(choice => {
        const btn = document.createElement('button');
        btn.classList.add('choice-btn');
        btn.setAttribute('role','listitem');
        btn.textContent = choice;
        btn.onclick = () => checkAnswer(choice, word);
        choicesDiv.appendChild(btn);
    });
    updateProgress();
    playAudio(word); // Auto play or button
}

// Generate Choices (correct + distractors)
// Generate multiple-choice options avoiding anagrams and tiny variants
function generateChoices(correct) {
    // Build pool from allWordsPool and current words arrays
    const pool = Array.from(new Set((allWordsPool || []).concat(words || []).filter(Boolean)));
    // Remove exact match
    const candidates = pool.filter(w => w.toLowerCase() !== correct.toLowerCase());
    // Filter out too-similar words
    const filtered = candidates.filter(w => !isTooSimilar(w, correct));
    // Shuffle
    for (let i = filtered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1)); [filtered[i], filtered[j]] = [filtered[j], filtered[i]];
    }
    const distractors = [];
    // pick distractors ensuring normalized uniqueness
    const normSet = new Set([normalizeWord(correct)]);
    for (let i=0;i<filtered.length && distractors.length<3;i++){
        const cand = filtered[i];
        const n = normalizeWord(cand);
        if (!n) continue;
        if (normSet.has(n)) continue;
        if (isTooSimilar(cand, correct)) continue;
        normSet.add(n);
        distractors.push(cand);
    }
    // Fallback if not enough distractors: add unrelated common words
    const fallbackWords = ["apple","river","school","chair","table","pencil","happy","yellow"];
    let idx = 0;
    while (distractors.length < 3 && idx < fallbackWords.length) {
        const f = fallbackWords[idx++];
        if (f.toLowerCase() !== correct.toLowerCase() && !isTooSimilar(f, correct)) distractors.push(f);
    }
    // Ensure final uniqueness
    const final = [correct, ...distractors].map(c => c.trim()).filter((v,i,a)=>a.indexOf(v)===i);
    while (final.length < 4) {
        const f = fallbackWords[Math.floor(Math.random()*fallbackWords.length)];
        if (final.map(normalizeWord).indexOf(normalizeWord(f))===-1 && !isTooSimilar(f, correct)) final.push(f);
    }
    return final.sort(() => Math.random() - 0.5).slice(0,4);
}

function normalizeWord(s) { return (s||'').toLowerCase().replace(/[^a-z]/g,''); }
function sortedLetters(s) { return normalizeWord(s).split('').sort().join(''); }
function levenshtein(a, b) {
    a = a || ''; b = b || '';
    const m = a.length, n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const d = Array.from({length: m+1}, (_,i)=>Array(n+1).fill(0));
    for (let i=0;i<=m;i++) d[i][0]=i;
    for (let j=0;j<=n;j++) d[0][j]=j;
    for (let i=1;i<=m;i++) for (let j=1;j<=n;j++) {
        const cost = a[i-1] === b[j-1] ? 0 : 1;
        d[i][j] = Math.min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1]+cost);
    }
    return d[m][n];
}
function isTooSimilar(a,b) {
    const an = normalizeWord(a), bn = normalizeWord(b);
    if (!an || !bn) return false;
    if (an === bn) return true;
    // anagrams
    if (sortedLetters(an) === sortedLetters(bn)) return true;
    // small edit distance
    if (levenshtein(an,bn) <= 1) return true;
    return false;
}

// Play Audio (using Web Speech API for pronunciation)
function playAudio(word = null) {
    if (!word) {
        const now = Date.now();
        const eligibleReview = reviewPile.filter(r => r && (r.nextReview||0) <= now).map(r => r.word);
        const wordList = eligibleReview.length > 0 ? eligibleReview : gameWords;
        word = wordList[currentWordIndex] || '';
    }
    if (!word) return;
    try {
        ensureTTSSession();
        // cancel any pending utterances to avoid queue delay
        try { window.speechSynthesis.cancel(); } catch(e){}
        // Small microtask delay can help the engine reset on some browsers
        const utter = new SpeechSynthesisUtterance(word);
        // prefer British English hint
        utter.lang = 'en-GB';
        if (chosenVoice) utter.voice = chosenVoice;
        utter.rate = 0.95;
        utter.pitch = 1.5; // childlike higher pitch
        utter.volume = 1;
        // Ensure immediate playback by speaking right away after cancel
        window.speechSynthesis.speak(utter);
    } catch (e) { console.warn('TTS error', e); }
}

// Check Answer
function checkAnswer(selected, correct) {
    attempts++;
    const feedback = document.getElementById('feedback');
    if (selected === correct) {
        feedback.textContent = 'Correct! 🎉';
        correctCount++;
        removeFromPile(correct);
    } else {
        feedback.textContent = `Wrong. Correct is ${correct}.`;
        addToReview(correct);
    }
    // Save this answer to results collection for teacher history
    try { saveResult({ studentId: currentStudent ? currentStudent.id : null, studentName: currentStudent ? currentStudent.name : null, word: correct, selected, correct: selected === correct, timestamp: Date.now(), sessionId: startTime || Date.now() }); } catch(e){console.warn(e)}
    setTimeout(() => {
        feedback.textContent = '';
        currentWordIndex++;
        loadNextWord();
    }, 1200);
}

// Persist individual answer result for teacher review
async function saveResult(entry) {
    if (!entry || !entry.studentId) return;
    try {
        // attach metadata
        entry.createdAt = Date.now();
        entry.createdBy = currentUser ? currentUser.uid : null;
        await db.collection('results').add(entry);
    } catch (e) { console.error('Failed to save result', e); }
}

// Load and render results list (teacher tab)
async function loadResults() {
    const filter = document.getElementById('results-student-filter');
    const query = db.collection('results').orderBy('timestamp','desc').limit(500);
    const snapshot = await query.get();
    // cache locally for simple filtering
    window._resultsCache = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    renderResultsList();
}

function renderResultsList() {
    const out = document.getElementById('results-list');
    const filterVal = (document.getElementById('results-student-filter')||{}).value || '';
    out.innerHTML = '';
    const list = (window._resultsCache || []).filter(r => r.studentName && r.studentName.toLowerCase().includes(filterVal.toLowerCase()));
    list.forEach(r => {
        const div = document.createElement('div');
        div.className = 'result-entry';
        const left = document.createElement('div');
        left.innerHTML = `<div><strong>${escapeHtml(r.studentName||'')}</strong> — <span class="meta">${new Date(r.timestamp).toLocaleString()}</span></div><div class="meta">Word: ${escapeHtml(r.word||'')} — Selected: ${escapeHtml(r.selected||'')}</div>`;
        const right = document.createElement('div');
        const del = document.createElement('button');
        del.className = 'btn secondary';
        del.textContent = 'Delete';
        del.onclick = async () => { if (confirm('Delete this result?')) { await db.collection('results').doc(r.id).delete(); await loadResults(); } };
        right.appendChild(del);
        div.appendChild(left);
        div.appendChild(right);
        out.appendChild(div);
    });
}

// Remove from Current Pile
function removeFromPile(word) {
    // Only remove from the runtime session list and review; do not mutate teacher master words
    gameWords = gameWords.filter(w => w !== word);
    reviewPile = reviewPile.filter(r => (r && r.word ? r.word !== word : r !== word));
    saveProgress();
}

// Add to Review
function addToReview(word) {
    if (!word) return;
    const exists = reviewPile.find(r => (r && r.word ? r.word.toLowerCase() === word.toLowerCase() : String(r).toLowerCase() === word.toLowerCase()));
    const daysOptions = [1,2,3,5,7];
    const days = daysOptions[Math.floor(Math.random()*daysOptions.length)];
    const next = Date.now() + days * 24 * 60 * 60 * 1000;
    if (exists) {
        // bump nextReview a bit forward
        exists.nextReview = Math.max(exists.nextReview || 0, next);
    } else {
        reviewPile.push({ word, nextReview: next });
    }
    saveProgress();
}

// Save Progress (Real-time)
function saveProgress() {
    if (!currentStudent) return;
    // Persist only the review pile so the teacher's master word list remains authoritative
    // Store as array of objects {word,nextReview}
    try {
        const toSave = (reviewPile || []).map(r => (typeof r === 'string') ? { word: r, nextReview: 0 } : (r.word ? r : { word: String(r), nextReview: 0 }));
        db.collection('students').doc(currentStudent.id).update({ review: toSave });
    } catch (e) { console.warn('Failed to persist progress', e); }
}

// Update Progress Bar
function updateProgress() {
    const total = sessionTotal || (gameWords.length + reviewPile.length);
    const completed = correctCount;
    const pb = document.getElementById('progress-bar');
    if (pb) pb.value = total > 0 ? (completed / total) * 100 : 0;
}

// End Game Manually
function endGame() {
    saveScore(true);
    showResults();
}

// Save Score
async function saveScore(manualEnd = false) {
    if (!currentStudent) return;
    const timeTaken = (Date.now() - startTime) / 1000; // seconds
    const accuracy = attempts > 0 ? (correctCount / attempts) * 100 : 0;
    const safeAttempts = attempts || 1;
    let score = accuracy - (timeTaken / 60) + (100 / safeAttempts);
    if (!isFinite(score)) score = 0;
    const scoreNum = Math.max(0, Number(score));
    await db.collection('students').doc(currentStudent.id).update({ score: scoreNum });
    await loadLeaderboard(!!currentUser);
    // schedule remaining unattempted words for review
    try { scheduleRemainingForReview(); } catch(e) { console.warn('scheduleRemainingForReview failed', e); }
}

// Schedule remaining unattempted runtime words into review with randomized nextReview days
function scheduleRemainingForReview() {
    if (!currentStudent) return;
    const remaining = (gameWords || []).slice();
    if (!remaining || remaining.length === 0) return;
    const daysOptions = [1,2,3,5,7,10];
    const now = Date.now();
    remaining.forEach(w => {
        if (!w) return;
        const exists = reviewPile.find(r => (r && r.word ? r.word.toLowerCase() === String(w).toLowerCase() : String(r).toLowerCase() === String(w).toLowerCase()));
        if (exists) return;
        const days = daysOptions[Math.floor(Math.random()*daysOptions.length)];
        const next = now + days * 24 * 60 * 60 * 1000;
        reviewPile.push({ word: w, nextReview: next });
    });
    saveProgress();
}

// Show Student Results
function showResults() {
    showPage('student-results');
    const accuracy = attempts > 0 ? (correctCount / attempts) * 100 : 0;
    document.getElementById('personal-score').textContent = `${currentStudent.name}: ${accuracy.toFixed(2)}% Accuracy, ${attempts} Attempts, Rank: Calculating...`;
    loadLeaderboard(false); // Anon for student
}

// Load Leaderboard
async function loadLeaderboard(forTeacher = false) {
    const snapshot = await db.collection('students').orderBy('score', 'desc').get();
    scores = {};
    let rank = 1;
    snapshot.forEach(doc => {
        const sc = Number(doc.data().score) || 0;
        scores[doc.id] = { name: doc.data().name, score: sc, rank };
        rank++;
    });
    // Also refresh overview leaderboard and recent uploads when teacher view
    if (forTeacher) {
        loadRecentUploads();
        // overview list already updated by renderStudentsGridFromSnapshot when students loaded
    }

    if (forTeacher) {
        const lb = document.getElementById('teacher-leaderboard');
        lb.innerHTML = '';
        Object.values(scores).forEach(s => {
            const li = document.createElement('li');
            li.textContent = `${s.name} - ${s.score.toFixed(2)}%`;
            lb.appendChild(li);
        });
    } else {
        const anonLb = document.getElementById('anon-leaderboard');
        anonLb.innerHTML = '';
        Object.values(scores).forEach((s, idx) => {
            const li = document.createElement('li');
            li.textContent = `Student ${String.fromCharCode(65 + idx)} - ${s.score.toFixed(2)}%`;
            anonLb.appendChild(li);
        });
        // Update personal rank if available
        if (currentStudent && scores[currentStudent.id]) {
            document.getElementById('personal-score').textContent += `, Rank: ${scores[currentStudent.id].rank}`;
        }
    }
}

// Back to Start
function backToStart() {
    currentStudent = null;
    words = [];
    reviewPile = [];
    // schedule any remaining runtime words before going back
    try { scheduleRemainingForReview(); } catch(e){/* ignore */}
    gameWords = [];
    showPage('student-start');
}
// Expose commonly-used functions to the global `window` so inline `onclick` handlers work
try {
    if (typeof teacherLogin !== 'undefined') window.teacherLogin = teacherLogin;
    if (typeof teacherUploadFile !== 'undefined') window.teacherUploadFile = teacherUploadFile;
    if (typeof addStudent !== 'undefined') window.addStudent = addStudent;
    if (typeof logout !== 'undefined') window.logout = logout;
    if (typeof showTeacherTab !== 'undefined') window.showTeacherTab = showTeacherTab;
    if (typeof startGame !== 'undefined') window.startGame = startGame;
    if (typeof startGameFromProfile !== 'undefined') window.startGameFromProfile = startGameFromProfile;
    if (typeof backToStart !== 'undefined') window.backToStart = backToStart;
    if (typeof playAudio !== 'undefined') window.playAudio = playAudio;
    if (typeof endGame !== 'undefined') window.endGame = endGame;
    if (typeof saveStudentEdits !== 'undefined') window.saveStudentEdits = saveStudentEdits;
    if (typeof closeModal !== 'undefined') window.closeModal = closeModal;
    if (typeof uploadWords !== 'undefined') window.uploadWords = uploadWords;
    if (typeof openEditModal !== 'undefined') window.openEditModal = openEditModal;
} catch (e) { /* ignore exposure errors */ }

//# sourceMappingURL=app.js.map

