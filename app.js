// ============================================
// Ultrasonic Attendance — Phase 2
// Hardcoded profiles + Face Recognition + ggwave
// ============================================

// ---- Hardcoded Profiles ----
const PROFILES = [
    { roll: '1', name: 'prof',     password: '1', role: 'admin'   },
    { roll: '1', name: 'krish',    password: '1', role: 'student' },
    { roll: '2', name: 'krishh',   password: '2', role: 'student' },
    { roll: '3', name: 'krishhh',  password: '3', role: 'student' },
];

// ---- Current logged-in user ----
let currentUser = null;

// ---- ggwave state ----
let ggwaveModule = null;
let ggwaveInstanceTx = null;
let ggwaveInstanceRx = null;
let txAudioCtx = null;
let rxAudioCtx = null;

// ---- Receiver state ----
let isListening = false;
let rxStream = null;
let rxProcessor = null;
let rxSource = null;

// ---- Face recognition state ----
let faceModelsLoaded = false;
let faceStream = null;
let faceResolve = null;
let faceReject = null;

// ============================================
// Storage
// ============================================
const STORAGE_KEYS = {
    ATTENDANCE: 'ua_attendance',
    FACE_PREFIX: 'ua_face_'  // keyed per student: ua_face_1, ua_face_2, etc.
};

function getAttendance() { return JSON.parse(localStorage.getItem(STORAGE_KEYS.ATTENDANCE) || '[]'); }
function saveAttendance(r) { localStorage.setItem(STORAGE_KEYS.ATTENDANCE, JSON.stringify(r)); }

function getFaceDescriptor(roll) {
    const data = localStorage.getItem(STORAGE_KEYS.FACE_PREFIX + roll);
    if (!data) return null;
    return new Float32Array(JSON.parse(data));
}
function saveFaceDescriptor(roll, descriptor) {
    localStorage.setItem(STORAGE_KEYS.FACE_PREFIX + roll, JSON.stringify(Array.from(descriptor)));
}
function clearFaceDescriptor(roll) {
    localStorage.removeItem(STORAGE_KEYS.FACE_PREFIX + roll);
}

// ============================================
// Init
// ============================================
window.addEventListener('load', async () => {
    // Load ggwave
    if (typeof ggwave_factory !== 'undefined') {
        ggwave_factory().then(m => {
            ggwaveModule = m;
            console.log("ggwave loaded.");
        }).catch(err => console.error("ggwave failed:", err));
    }

    // Load face models
    await loadFaceModels();
});

async function loadFaceModels() {
    const el = document.getElementById('model-loading');
    try {
        const URL = 'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@master/weights';
        await Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri(URL),
            faceapi.nets.faceLandmark68TinyNet.loadFromUri(URL),
            faceapi.nets.faceRecognitionNet.loadFromUri(URL)
        ]);
        faceModelsLoaded = true;
        el.classList.add('hidden');
        console.log("Face models loaded.");
    } catch (err) {
        console.error("Face models failed:", err);
        el.innerHTML = '<span style="color:#ef4444">⚠ Face models failed — check internet</span>';
    }
}

// ============================================
// Login
// ============================================
function doLogin() {
    const roll = document.getElementById('login-roll').value.trim();
    const pass = document.getElementById('login-pass').value.trim();
    const statusDiv = document.getElementById('login-status');

    if (!roll || !pass) {
        statusDiv.className = 'status error';
        statusDiv.textContent = 'Enter roll number and password';
        return;
    }

    // Find matching profile
    const user = PROFILES.find(p => p.roll === roll && p.password === pass);

    if (!user) {
        statusDiv.className = 'status error';
        statusDiv.textContent = 'Invalid roll number or password';
        return;
    }

    currentUser = user;
    statusDiv.textContent = '';

    // Hide login, show logged-in view
    document.getElementById('login-screen').style.display = 'none';
    const loggedInView = document.getElementById('logged-in-view');
    loggedInView.style.display = 'flex';

    // Set user bar
    document.getElementById('user-name').textContent = user.name;
    document.getElementById('user-role').textContent = user.role === 'admin' ? 'Professor' : 'Student — Roll #' + user.roll;
    document.getElementById('user-avatar').textContent = user.name.charAt(0).toUpperCase();
    document.getElementById('user-avatar').className = 'user-avatar ' + (user.role === 'admin' ? 'admin-avatar' : 'student-avatar');

    // Show the right panel
    if (user.role === 'admin') {
        document.getElementById('panel-admin').classList.add('active');
        document.getElementById('panel-student').classList.remove('active');
        generateToken();
        renderRoster();
        renderAttendanceLog();
    } else {
        document.getElementById('panel-student').classList.add('active');
        document.getElementById('panel-admin').classList.remove('active');
        checkFaceRegistration();
    }

    showToast('Welcome, ' + user.name + '!', 'success');
}

function doLogout() {
    if (isListening) stopListening();
    currentUser = null;

    document.getElementById('logged-in-view').style.display = 'none';
    document.getElementById('login-screen').style.display = 'block';
    document.getElementById('panel-admin').classList.remove('active');
    document.getElementById('panel-student').classList.remove('active');
    document.getElementById('login-roll').value = '';
    document.getElementById('login-pass').value = '';

    // Reset student UI
    document.getElementById('received-token').textContent = '—';
    document.getElementById('received-label').textContent = 'Waiting for signal…';
    document.getElementById('received-box').className = 'received-box waiting';
    document.getElementById('attendance-badge').className = 'attendance-badge';

    showToast('Logged out', 'info');
}

// ============================================
// Token Generator
// ============================================
function generateToken() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let token = '';
    for (let i = 0; i < 4; i++) token += chars.charAt(Math.floor(Math.random() * chars.length));
    const el = document.getElementById('tx-text');
    if (el) el.value = token;
}

// ============================================
// Toast
// ============================================
let toastTimer = null;
function showToast(msg, type = 'info') {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast toast-' + type + ' show';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}

// ============================================
// ADMIN — Roster (shows the 3 students)
// ============================================
function renderRoster() {
    const students = PROFILES.filter(p => p.role === 'student');
    document.getElementById('roster-count').textContent = students.length;
    document.getElementById('roster-body').innerHTML = students.map((s, i) => `
        <tr>
            <td>${i + 1}</td>
            <td>${esc(s.name)}</td>
            <td>${esc(s.roll)}</td>
        </tr>
    `).join('');
}

// ============================================
// ADMIN — Attendance Log
// ============================================
function renderAttendanceLog() {
    const today = new Date().toDateString();
    const records = getAttendance().filter(r => new Date(r.timestamp).toDateString() === today);
    const tbody = document.getElementById('attendance-body');
    document.getElementById('attendance-count').textContent = records.length;

    if (records.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No attendance yet</td></tr>';
        return;
    }
    tbody.innerHTML = records.map(r => `
        <tr>
            <td>${esc(r.name)}</td>
            <td>${esc(r.roll)}</td>
            <td><strong>${esc(r.token)}</strong></td>
            <td>${new Date(r.timestamp).toLocaleTimeString()}</td>
            <td>${r.faceMatch ? '✅' : '⚠️'}</td>
        </tr>
    `).join('');
}

function clearAttendanceLog() {
    const today = new Date().toDateString();
    saveAttendance(getAttendance().filter(r => new Date(r.timestamp).toDateString() !== today));
    renderAttendanceLog();
    showToast('Log cleared', 'info');
}

// ============================================
// STUDENT — Face Registration Check
// ============================================
function checkFaceRegistration() {
    if (!currentUser) return;
    const hasFace = getFaceDescriptor(currentUser.roll) !== null;
    document.getElementById('card-face-register').style.display = hasFace ? 'none' : 'block';
    document.getElementById('card-face-done').style.display = hasFace ? 'block' : 'none';
}

function reRegisterFace() {
    if (currentUser) clearFaceDescriptor(currentUser.roll);
    checkFaceRegistration();
}

// ============================================
// Face Camera — Shared
// ============================================
async function startFaceCamera() {
    const video = document.getElementById('face-video');
    const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 320 } }
    });
    video.srcObject = stream;
    faceStream = stream;
    return new Promise(resolve => { video.onloadedmetadata = () => { video.play(); resolve(); }; });
}

function stopFaceCamera() {
    if (faceStream) { faceStream.getTracks().forEach(t => t.stop()); faceStream = null; }
    const v = document.getElementById('face-video');
    if (v) v.srcObject = null;
}

function showFaceOverlay(title, desc) {
    document.getElementById('face-overlay-title').textContent = title;
    document.getElementById('face-overlay-desc').textContent = desc;
    document.getElementById('face-status').textContent = 'Starting camera…';
    document.getElementById('face-status').style.color = '';
    document.querySelector('.face-video-wrap').className = 'face-video-wrap';
    document.getElementById('face-overlay').classList.add('show');
}

function hideFaceOverlay() {
    document.getElementById('face-overlay').classList.remove('show');
    stopFaceCamera();
}

function cancelFaceVerification() {
    hideFaceOverlay();
    if (faceReject) { faceReject(new Error('cancelled')); faceReject = null; faceResolve = null; }
}

// ============================================
// Face Registration
// ============================================
async function startFaceRegistration() {
    if (!currentUser) return;
    if (!faceModelsLoaded) { showToast('Face models still loading…', 'info'); return; }

    const statusDiv = document.getElementById('reg-status');
    showFaceOverlay('Register Your Face', 'Position your face in the circle');

    try {
        await startFaceCamera();
        const video = document.getElementById('face-video');
        const faceStatusDiv = document.getElementById('face-status');
        faceStatusDiv.textContent = 'Looking for your face…';

        let descriptor = null;
        const start = Date.now();

        while (!descriptor && (Date.now() - start) < 15000) {
            const det = await faceapi
                .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ scoreThreshold: 0.5 }))
                .withFaceLandmarks(true)
                .withFaceDescriptor();

            if (det) {
                descriptor = det.descriptor;
                faceStatusDiv.textContent = '✓ Face captured!';
                faceStatusDiv.style.color = '#10b981';
                document.querySelector('.face-video-wrap').classList.add('match');
            } else {
                faceStatusDiv.textContent = 'Move your face into the circle…';
                await sleep(300);
            }
        }

        if (!descriptor) {
            faceStatusDiv.textContent = '✗ No face detected';
            faceStatusDiv.style.color = '#ef4444';
            await sleep(1500);
            hideFaceOverlay();
            statusDiv.className = 'status error';
            statusDiv.textContent = 'Try again';
            return;
        }

        saveFaceDescriptor(currentUser.roll, descriptor);
        await sleep(1000);
        hideFaceOverlay();
        checkFaceRegistration();
        showToast('✓ Face registered!', 'success');

    } catch (err) {
        hideFaceOverlay();
        if (err.message !== 'cancelled') {
            statusDiv.className = 'status error';
            statusDiv.textContent = 'Error: ' + err.message;
        }
    }
}

// ============================================
// Face Verification
// ============================================
function verifyFace() {
    return new Promise(async (resolve, reject) => {
        faceResolve = resolve;
        faceReject = reject;

        if (!currentUser) { resolve({ match: false }); return; }

        const stored = getFaceDescriptor(currentUser.roll);
        if (!stored) { resolve({ match: false, reason: 'no_face' }); return; }
        if (!faceModelsLoaded) { resolve({ match: false, reason: 'no_models' }); return; }

        showFaceOverlay('Verify Your Identity', 'Look at the camera to mark attendance');

        try {
            await startFaceCamera();
            const video = document.getElementById('face-video');
            const faceStatusDiv = document.getElementById('face-status');
            faceStatusDiv.textContent = 'Scanning your face…';

            const start = Date.now();
            let matched = false;

            while (!matched && (Date.now() - start) < 10000) {
                const det = await faceapi
                    .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ scoreThreshold: 0.5 }))
                    .withFaceLandmarks(true)
                    .withFaceDescriptor();

                if (det) {
                    const distance = faceapi.euclideanDistance(det.descriptor, stored);
                    console.log('Face distance:', distance);

                    if (distance < 0.6) {
                        matched = true;
                        faceStatusDiv.textContent = '✓ Face matched!';
                        faceStatusDiv.style.color = '#10b981';
                        document.querySelector('.face-video-wrap').classList.add('match');
                    } else {
                        faceStatusDiv.textContent = `Verifying… (${Math.round((1 - distance) * 100)}%)`;
                    }
                } else {
                    faceStatusDiv.textContent = 'Looking for face…';
                }
                await sleep(300);
            }

            if (matched) {
                await sleep(1000);
                hideFaceOverlay();
                resolve({ match: true });
            } else {
                faceStatusDiv.textContent = '✗ Face not matched';
                faceStatusDiv.style.color = '#ef4444';
                document.querySelector('.face-video-wrap').classList.add('no-match');
                await sleep(1500);
                hideFaceOverlay();
                resolve({ match: false, reason: 'no_match' });
            }
        } catch (err) {
            hideFaceOverlay();
            resolve({ match: false, reason: err.message === 'cancelled' ? 'cancelled' : 'error' });
        }

        faceResolve = null;
        faceReject = null;
    });
}

// ============================================
// ADMIN — Transmitter
// ============================================
document.getElementById('btn-broadcast').addEventListener('click', async () => {
    if (!ggwaveModule) { showToast("Audio engine loading…", "info"); return; }

    try {
        if (!txAudioCtx) txAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (txAudioCtx.state === 'suspended') await txAudioCtx.resume();

        const text = document.getElementById('tx-text').value.trim();
        const proto = document.getElementById('tx-protocol').value;
        if (!text) { showToast("Enter a code", "error"); return; }

        const btn = document.getElementById('btn-broadcast');
        const stat = document.getElementById('broadcast-status');
        btn.disabled = true;
        stat.className = 'status info';
        stat.textContent = 'Broadcasting…';

        setTimeout(() => {
            try {
                if (!ggwaveInstanceTx) ggwaveInstanceTx = ggwaveModule.init(ggwaveModule.getDefaultParameters());

                let pid = ggwaveModule.ProtocolId ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_NORMAL || 3) : 3;
                if (proto === 'Ultrasound-Fast') pid = ggwaveModule.ProtocolId ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST || 4) : 4;

                const vol = parseInt(document.getElementById('tx-volume').value) || 10;
                const raw = ggwaveModule.encode(ggwaveInstanceTx, text, pid, vol);
                const buf = new ArrayBuffer(raw.byteLength);
                new raw.constructor(buf).set(raw);
                const floats = new Float32Array(buf);

                const fade = Math.floor(txAudioCtx.sampleRate * 0.02);
                for (let i = 0; i < fade; i++) {
                    floats[i] *= (i / fade);
                    floats[floats.length - 1 - i] *= (i / fade);
                }

                const abuf = txAudioCtx.createBuffer(1, floats.length, txAudioCtx.sampleRate);
                abuf.getChannelData(0).set(floats);
                const src = txAudioCtx.createBufferSource();
                src.buffer = abuf;
                src.connect(txAudioCtx.destination);
                src.onended = () => {
                    btn.disabled = false;
                    stat.className = 'status success';
                    stat.textContent = 'Broadcast complete ✓';
                    showToast('Code broadcast!', 'success');
                };
                src.start(0);
            } catch (err) {
                btn.disabled = false;
                stat.className = 'status error';
                stat.textContent = 'Error: ' + err.message;
                console.error(err);
            }
        }, 50);
    } catch (err) { console.error(err); }
});

// ============================================
// STUDENT — Receiver
// ============================================
document.getElementById('btn-listen').addEventListener('click', async () => {
    if (!ggwaveModule) { showToast("Audio engine loading…", "info"); return; }
    if (!currentUser) { showToast("Login first", "error"); return; }

    if (!getFaceDescriptor(currentUser.roll)) {
        showToast("Register your face first", "error");
        return;
    }

    if (isListening) { stopListening(); return; }

    const btn = document.getElementById('btn-listen');
    const stat = document.getElementById('listen-status');

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });

        if (!rxAudioCtx) rxAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (rxAudioCtx.state === 'suspended') await rxAudioCtx.resume();
        if (!ggwaveInstanceRx) ggwaveInstanceRx = ggwaveModule.init(ggwaveModule.getDefaultParameters());

        const source = rxAudioCtx.createMediaStreamSource(stream);
        const processor = rxAudioCtx.createScriptProcessor(4096, 1, 1);
        const gain = rxAudioCtx.createGain();
        gain.gain.value = 0;

        source.connect(processor);
        processor.connect(gain);
        gain.connect(rxAudioCtx.destination);

        processor.onaudioprocess = function(e) {
            const input = e.inputBuffer.getChannelData(0);
            const copy = new ArrayBuffer(input.byteLength);
            new input.constructor(copy).set(input);

            const res = ggwaveModule.decode(ggwaveInstanceRx, new Int8Array(copy));
            if (res && res.length > 0) {
                const text = new TextDecoder("utf-8").decode(res);
                console.log("TOKEN RECEIVED:", text);
                onTokenDetected(text);
            }
        };

        isListening = true;
        rxStream = stream;
        rxSource = source;
        rxProcessor = processor;

        btn.textContent = 'Stop Listening';
        btn.className = 'btn btn-student-stop';
        stat.className = 'status info';
        stat.textContent = 'Listening…';
        showToast('Listening for signal', 'info');

    } catch (err) {
        console.error("Mic error:", err);
        showToast('Mic failed', 'error');
        stat.className = 'status error';
        stat.textContent = err.message;
    }
});

function stopListening() {
    if (rxProcessor) { rxProcessor.disconnect(); rxProcessor = null; }
    if (rxSource) { rxSource.disconnect(); rxSource = null; }
    if (rxStream) { rxStream.getTracks().forEach(t => t.stop()); rxStream = null; }
    isListening = false;
    document.getElementById('btn-listen').textContent = 'Start Listening';
    document.getElementById('btn-listen').className = 'btn btn-student';
    document.getElementById('listen-status').textContent = '';
}

// ============================================
// Attendance Flow: Sound → Face → Save
// ============================================
let isVerifying = false;

async function onTokenDetected(token) {
    if (isVerifying) return;
    isVerifying = true;
    console.log("Starting face verify for:", token);

    if (!currentUser) { isVerifying = false; return; }

    try {
        const result = await verifyFace();
        console.log("Face result:", result);

        const record = {
            name: currentUser.name,
            roll: currentUser.roll,
            token: token,
            timestamp: new Date().toISOString(),
            faceMatch: result.match
        };

        const records = getAttendance();
        records.push(record);
        saveAttendance(records);
        console.log("Attendance saved:", record);

        showAttendanceResult(token, result.match);

    } catch (err) {
        console.error("Flow error:", err);
    }

    isVerifying = false;
}

function showAttendanceResult(token, faceMatch) {
    document.getElementById('received-token').textContent = token;
    document.getElementById('received-label').textContent =
        (faceMatch ? '✓ Face verified' : '⚠ Not verified') + ' at ' + new Date().toLocaleTimeString();
    document.getElementById('received-box').className = 'received-box detected';

    const badge = document.getElementById('attendance-badge');
    badge.className = 'attendance-badge show';
    badge.textContent = faceMatch ? '✓ Attendance Marked' : '⚠ Unverified';

    document.getElementById('listen-status').className = 'status success';
    document.getElementById('listen-status').textContent = 'Done ✓';

    showToast(faceMatch ? '✓ Attendance marked!' : '⚠ Marked (unverified)', faceMatch ? 'success' : 'info');
}

// ============================================
// Utilities
// ============================================
function esc(t) { const d = document.createElement('div'); d.textContent = t; return d.innerHTML; }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
