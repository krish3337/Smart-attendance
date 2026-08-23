// ============================================
// Ultrasonic Attendance — Phase 2
// Hardcoded profiles + IMPROVED Face Recognition + ggwave
// ============================================

// ---- Hardcoded Profiles ----
const PROFILES = [
    { roll: 'p1', name: 'p1', password: 'p1', role: 'admin' },
    { roll: 'p2', name: 'p2', password: 'p2', role: 'admin' },
    { roll: 'p3', name: 'p3', password: 'p3', role: 'admin' },
    { roll: 's1', name: 's1', password: 's1', role: 'student' },
    { roll: 's2', name: 's2', password: 's2', role: 'student' },
    { roll: 's3', name: 's3', password: 's3', role: 'student' },
    { roll: 's4', name: 's4', password: 's4', role: 'student' },
    { roll: 's5', name: 's5', password: 's5', role: 'student' },
];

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
// FACE RECOGNITION CONFIG — tuned for accuracy
// ============================================
const FACE_CONFIG = {
    // Registration: capture multiple descriptors for better matching
    REG_CAPTURES: 5,         
    REG_DELAY_MS: 600,       
    REG_TIMEOUT_MS: 20000,   

    // Verification: match against stored descriptors
    VERIFY_TIMEOUT_MS: 15000, // Increased time to allow for liveness check
    MATCH_THRESHOLD: 0.50,    // STRICTER threshold (was 0.55) to prevent proxies/lookalikes
    MIN_DETECT_SCORE: 0.5,    
    
    // Liveness Detection (Anti-Spoofing)
    LIVENESS_SMILE_THRESHOLD: 0.75, // Requires a genuine smile to pass

    // Camera
    CAM_WIDTH: 640,
    CAM_HEIGHT: 480,
    DETECT_INTERVAL_MS: 150,  
};

// ============================================
// Storage — stores MULTIPLE descriptors per student
// ============================================
const STORAGE_KEYS = {
    ATTENDANCE: 'ua_attendance',
    FACE_PREFIX: 'ua_face_'
};

function getAttendance() { return JSON.parse(localStorage.getItem(STORAGE_KEYS.ATTENDANCE) || '[]'); }
function saveAttendance(r) { localStorage.setItem(STORAGE_KEYS.ATTENDANCE, JSON.stringify(r)); }

function getFaceDescriptors(roll) {
    const data = localStorage.getItem(STORAGE_KEYS.FACE_PREFIX + roll);
    if (!data) return null;
    const arrays = JSON.parse(data);
    return arrays.map(arr => new Float32Array(arr));
}

function saveFaceDescriptors(roll, descriptors) {
    const arrays = descriptors.map(d => Array.from(d));
    localStorage.setItem(STORAGE_KEYS.FACE_PREFIX + roll, JSON.stringify(arrays));
}

function clearFaceDescriptor(roll) {
    localStorage.removeItem(STORAGE_KEYS.FACE_PREFIX + roll);
}

// ============================================
// Init
// ============================================
window.addEventListener('load', async () => {
    if (typeof ggwave_factory !== 'undefined') {
        ggwave_factory().then(m => {
            ggwaveModule = m;
            console.log("ggwave loaded.");
        }).catch(err => console.error("ggwave failed:", err));
    }
    await loadFaceModels();
});

// ============================================
// Load face-api.js Models
// ============================================
async function loadFaceModels() {
    const el = document.getElementById('model-loading');

    try {
        const URL = 'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@master/weights';
        console.log("Loading face models (SSD + Landmarks + Rec + Expressions)...");

        await Promise.all([
            faceapi.nets.ssdMobilenetv1.loadFromUri(URL),
            faceapi.nets.faceLandmark68Net.loadFromUri(URL),
            faceapi.nets.faceRecognitionNet.loadFromUri(URL),
            // NEW: Expression net for Liveness detection (anti-proxy)
            faceapi.nets.faceExpressionNet.loadFromUri(URL)
        ]);

        faceModelsLoaded = true;
        el.classList.add('hidden');
        console.log("Face models loaded successfully.");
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
    const stat = document.getElementById('login-status');

    if (!roll || !pass) { stat.className = 'status error'; stat.textContent = 'Enter roll number and password'; return; }

    const user = PROFILES.find(p => p.roll === roll && p.password === pass);
    if (!user) { stat.className = 'status error'; stat.textContent = 'Invalid credentials'; return; }

    currentUser = user;
    stat.textContent = '';

    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('logged-in-view').style.display = 'flex';

    document.getElementById('user-name').textContent = user.name;
    document.getElementById('user-role').textContent = user.role === 'admin' ? 'Professor' : 'Student — Roll #' + user.roll;
    document.getElementById('user-avatar').textContent = user.name.charAt(0).toUpperCase();
    document.getElementById('user-avatar').className = 'user-avatar ' + (user.role === 'admin' ? 'admin-avatar' : 'student-avatar');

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
    let t = '';
    for (let i = 0; i < 4; i++) t += chars.charAt(Math.floor(Math.random() * chars.length));
    const el = document.getElementById('tx-text');
    if (el) el.value = t;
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
// ADMIN — Roster
// ============================================
function renderRoster() {
    const students = PROFILES.filter(p => p.role === 'student');
    document.getElementById('roster-count').textContent = students.length;
    document.getElementById('roster-body').innerHTML = students.map((s, i) => `
        <tr><td>${i + 1}</td><td>${esc(s.name)}</td><td>${esc(s.roll)}</td></tr>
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
    const hasFace = getFaceDescriptors(currentUser.roll) !== null;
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
        video: {
            facingMode: 'user',
            width: { ideal: FACE_CONFIG.CAM_WIDTH },
            height: { ideal: FACE_CONFIG.CAM_HEIGHT }
        }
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
// Detect a single face — shared helper
// ============================================
async function detectFace(video, includeExpressions = false) {
    let query = faceapi
        .detectSingleFace(video, new faceapi.SsdMobilenetv1Options({
            minConfidence: FACE_CONFIG.MIN_DETECT_SCORE
        }))
        .withFaceLandmarks();    // Full 68 landmarks
        
    if (includeExpressions) {
        query = query.withFaceExpressions();
    }
    
    return await query.withFaceDescriptor();  // 128-d descriptor
}

// ============================================
// IMPROVED Face Registration — captures MULTIPLE descriptors
// ============================================
async function startFaceRegistration() {
    if (!currentUser) return;
    if (!faceModelsLoaded) { showToast('Face models still loading…', 'info'); return; }

    const statusDiv = document.getElementById('reg-status');
    showFaceOverlay('Register Your Face', 'Hold still — capturing multiple angles');

    try {
        await startFaceCamera();

        const video = document.getElementById('face-video');
        const faceStatusDiv = document.getElementById('face-status');
        const videoWrap = document.querySelector('.face-video-wrap');

        faceStatusDiv.textContent = 'Looking for your face…';

        const descriptors = [];
        const startTime = Date.now();
        let lastCaptureTime = 0;

        while (descriptors.length < FACE_CONFIG.REG_CAPTURES &&
               (Date.now() - startTime) < FACE_CONFIG.REG_TIMEOUT_MS) {

            const detection = await detectFace(video);

            if (detection) {
                const now = Date.now();
                // Only capture if enough time has passed (forces slight movement between captures)
                if (now - lastCaptureTime > FACE_CONFIG.REG_DELAY_MS) {
                    descriptors.push(detection.descriptor);
                    lastCaptureTime = now;

                    const count = descriptors.length;
                    const total = FACE_CONFIG.REG_CAPTURES;
                    faceStatusDiv.textContent = `✓ Captured ${count}/${total} — ${count < total ? 'move slightly…' : 'done!'}`;
                    faceStatusDiv.style.color = '#10b981';
                    videoWrap.classList.add('match');

                    // Brief visual feedback
                    if (count < total) {
                        await sleep(200);
                        videoWrap.classList.remove('match');
                        faceStatusDiv.style.color = '';
                    }
                }
            } else {
                faceStatusDiv.textContent = `Face not found… (${descriptors.length}/${FACE_CONFIG.REG_CAPTURES} captured)`;
                faceStatusDiv.style.color = '';
                videoWrap.classList.remove('match');
            }

            await sleep(FACE_CONFIG.DETECT_INTERVAL_MS);
        }

        if (descriptors.length === 0) {
            faceStatusDiv.textContent = '✗ No face detected. Try better lighting.';
            faceStatusDiv.style.color = '#ef4444';
            await sleep(2000);
            hideFaceOverlay();
            statusDiv.className = 'status error';
            statusDiv.textContent = 'Failed — try again with better lighting';
            return;
        }

        if (descriptors.length < FACE_CONFIG.REG_CAPTURES) {
            faceStatusDiv.textContent = `⚠ Only ${descriptors.length}/${FACE_CONFIG.REG_CAPTURES} captured — saving anyway`;
            faceStatusDiv.style.color = '#f59e0b';
        } else {
            faceStatusDiv.textContent = `✓ ${FACE_CONFIG.REG_CAPTURES} captures saved!`;
            faceStatusDiv.style.color = '#10b981';
            videoWrap.classList.add('match');
        }

        // Save ALL descriptors
        saveFaceDescriptors(currentUser.roll, descriptors);
        console.log(`Saved ${descriptors.length} face descriptors for roll ${currentUser.roll}`);

        await sleep(1200);
        hideFaceOverlay();
        checkFaceRegistration();
        showToast(`✓ Face registered (${descriptors.length} captures)!`, 'success');

    } catch (err) {
        hideFaceOverlay();
        if (err.message !== 'cancelled') {
            statusDiv.className = 'status error';
            statusDiv.textContent = 'Error: ' + err.message;
        }
    }
}

// ============================================
// IMPROVED Face Verification with LIVENESS DETECTION
// ============================================
function verifyFace() {
    return new Promise(async (resolve, reject) => {
        faceResolve = resolve;
        faceReject = reject;

        if (!currentUser) { resolve({ match: false }); return; }

        const storedDescriptors = getFaceDescriptors(currentUser.roll);
        if (!storedDescriptors || storedDescriptors.length === 0) {
            resolve({ match: false, reason: 'no_face' });
            return;
        }
        if (!faceModelsLoaded) {
            resolve({ match: false, reason: 'no_models' });
            return;
        }

        showFaceOverlay('Verify Identity', 'Look at the camera');

        try {
            await startFaceCamera();

            const video = document.getElementById('face-video');
            const faceStatusDiv = document.getElementById('face-status');
            const videoWrap = document.querySelector('.face-video-wrap');
            faceStatusDiv.textContent = 'Scanning your face…';

            const startTime = Date.now();
            let bestDistance = Infinity;
            
            // State machine: 0 = Searching, 1 = Matched (Checking Liveness), 2 = Success
            let phase = 0; 
            
            while (phase < 2 && (Date.now() - startTime) < FACE_CONFIG.VERIFY_TIMEOUT_MS) {
                // In phase 1 (Liveness), we need expressions
                const detection = await detectFace(video, phase === 1);

                if (detection) {
                    if (phase === 0) {
                        // PHASE 0: Match Face
                        let minDist = Infinity;
                        for (const stored of storedDescriptors) {
                            const dist = faceapi.euclideanDistance(detection.descriptor, stored);
                            if (dist < minDist) minDist = dist;
                        }

                        bestDistance = Math.min(bestDistance, minDist);
                        const confidence = Math.max(0, Math.round((1 - minDist) * 100));

                        if (minDist < FACE_CONFIG.MATCH_THRESHOLD) {
                            // Match found! Move to Liveness Phase
                            phase = 1;
                            faceStatusDiv.textContent = '✓ Matched! Now SMILE to prove you are real 😀';
                            faceStatusDiv.style.color = '#3b82f6'; // Blue prompt for action
                            videoWrap.classList.add('match');
                        } else {
                            faceStatusDiv.textContent = `Verifying… ${confidence}% match`;
                            faceStatusDiv.style.color = confidence > 40 ? '#f59e0b' : '';
                        }
                    } else if (phase === 1) {
                        // PHASE 1: Liveness Check (Smile)
                        const happyScore = detection.expressions ? detection.expressions.happy : 0;
                        console.log(`Liveness check - smile score: ${happyScore.toFixed(3)}`);
                        
                        if (happyScore > FACE_CONFIG.LIVENESS_SMILE_THRESHOLD) {
                            // Liveness passed!
                            phase = 2;
                            faceStatusDiv.textContent = '✓ Liveness verified! 😀';
                            faceStatusDiv.style.color = '#10b981'; // Green
                        } else {
                            // Still waiting for smile
                            // Re-verify the face identity at the same time to ensure they didn't swap
                            let minDist = Infinity;
                            for (const stored of storedDescriptors) {
                                const dist = faceapi.euclideanDistance(detection.descriptor, stored);
                                if (dist < minDist) minDist = dist;
                            }
                            
                            if (minDist > FACE_CONFIG.MATCH_THRESHOLD + 0.05) {
                                // Face changed during liveness check! Fall back to phase 0.
                                phase = 0;
                                videoWrap.classList.remove('match');
                                faceStatusDiv.style.color = '';
                            } else {
                                faceStatusDiv.textContent = 'Please SMILE to confirm attendance 😀';
                            }
                        }
                    }
                } else {
                    faceStatusDiv.textContent = 'Looking for face…';
                    faceStatusDiv.style.color = '';
                }

                await sleep(FACE_CONFIG.DETECT_INTERVAL_MS);
            }

            if (phase === 2) {
                await sleep(1000);
                hideFaceOverlay();
                resolve({ match: true, distance: bestDistance, liveness: true });
            } else {
                const reason = phase === 1 ? 'Failed liveness check (did not smile)' : `Not matched (best: ${Math.max(0, Math.round((1 - bestDistance) * 100))}%)`;
                faceStatusDiv.textContent = `✗ ${reason}`;
                faceStatusDiv.style.color = '#ef4444';
                videoWrap.classList.remove('match');
                videoWrap.classList.add('no-match');
                await sleep(2500);
                hideFaceOverlay();
                resolve({ match: false, reason: 'no_match', distance: bestDistance, liveness: false });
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

                let pid = ggwaveModule.ProtocolId ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST || 4) : 4;
                if (proto === 'Ultrasound-Normal') pid = ggwaveModule.ProtocolId ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_NORMAL || 3) : 3;
                if (proto === 'Ultrasound-Fastest') pid = ggwaveModule.ProtocolId ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FASTEST || 5) : 5;

                const vol = parseInt(document.getElementById('tx-volume').value) || 10;
                const raw = ggwaveModule.encode(ggwaveInstanceTx, text, pid, vol);
                const buf = new ArrayBuffer(raw.byteLength);
                new raw.constructor(buf).set(raw);
                const floats = new Float32Array(buf);

                const fade = Math.floor(txAudioCtx.sampleRate * 0.05); // 50ms anti-click envelope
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
// STUDENT — Receiver (with noise filtering)
// ============================================
document.getElementById('btn-listen').addEventListener('click', async () => {
    if (!ggwaveModule) { showToast("Audio engine loading…", "info"); return; }
    if (!currentUser) { showToast("Login first", "error"); return; }

    if (!getFaceDescriptors(currentUser.roll)) {
        showToast("Register your face first", "error");
        return;
    }

    if (isListening) { stopListening(); return; }

    const btn = document.getElementById('btn-listen');
    const stat = document.getElementById('listen-status');

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                // Request high sample rate for better ultrasonic capture
                sampleRate: { ideal: 48000 }
            }
        });

        if (!rxAudioCtx) rxAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (rxAudioCtx.state === 'suspended') await rxAudioCtx.resume();
        if (!ggwaveInstanceRx) ggwaveInstanceRx = ggwaveModule.init(ggwaveModule.getDefaultParameters());

        console.log("Rx sample rate:", rxAudioCtx.sampleRate);

        const source = rxAudioCtx.createMediaStreamSource(stream);

        // HIGH-PASS FILTER at 10kHz — kills all low-frequency noise
        // (voices, AC, fans, traffic, music) before it reaches the decoder.
        // ggwave ultrasound operates at ~15-19kHz so this is safe.
        const highPass = rxAudioCtx.createBiquadFilter();
        highPass.type = 'highpass';
        highPass.frequency.value = 10000;  // 10 kHz cutoff
        highPass.Q.value = 0.7;            // Butterworth response (flat passband)

        // Smaller buffer = faster detection (2048 vs 4096)
        const processor = rxAudioCtx.createScriptProcessor(2048, 1, 1);
        const gain = rxAudioCtx.createGain();
        gain.gain.value = 0;

        // Chain: mic → high-pass filter → processor → silent output
        source.connect(highPass);
        highPass.connect(processor);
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
