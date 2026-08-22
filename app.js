// ============================================
// Ultrasonic Attendance — Phase 2
// ggwave + face-api.js Face Recognition
// Storage: localStorage (all face data stays on device)
// ============================================

// ---- ggwave state ----
let ggwaveModule = null;
let ggwaveInstanceTx = null;
let ggwaveInstanceRx = null;

// ---- Audio contexts ----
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
let faceMode = null; // 'register' or 'verify'
let faceResolve = null; // Promise resolve for verification
let faceReject = null;

// ============================================
// Storage Keys
// ============================================
const STORAGE_KEYS = {
    STUDENTS: 'ua_students',
    ATTENDANCE: 'ua_attendance',
    REGISTRATION: 'ua_my_registration',
    FACE_DESCRIPTOR: 'ua_my_face'
};

function getStudents() { return JSON.parse(localStorage.getItem(STORAGE_KEYS.STUDENTS) || '[]'); }
function saveStudents(s) { localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(s)); }
function getAttendance() { return JSON.parse(localStorage.getItem(STORAGE_KEYS.ATTENDANCE) || '[]'); }
function saveAttendance(r) { localStorage.setItem(STORAGE_KEYS.ATTENDANCE, JSON.stringify(r)); }
function getMyRegistration() { return JSON.parse(localStorage.getItem(STORAGE_KEYS.REGISTRATION) || 'null'); }
function saveMyRegistration(r) { localStorage.setItem(STORAGE_KEYS.REGISTRATION, JSON.stringify(r)); }
function getMyFaceDescriptor() {
    const data = localStorage.getItem(STORAGE_KEYS.FACE_DESCRIPTOR);
    if (!data) return null;
    return new Float32Array(JSON.parse(data));
}
function saveMyFaceDescriptor(descriptor) {
    localStorage.setItem(STORAGE_KEYS.FACE_DESCRIPTOR, JSON.stringify(Array.from(descriptor)));
}

// ============================================
// Initialize on page load
// ============================================
window.addEventListener('load', async () => {
    // Load ggwave
    if (typeof ggwave_factory !== 'undefined') {
        ggwave_factory().then(function(module) {
            ggwaveModule = module;
            console.log("ggwave loaded.");
        }).catch(err => {
            console.error("ggwave failed:", err);
            showToast("Audio engine failed to load", "error");
        });
    }

    // Load face-api.js models
    await loadFaceModels();

    // Generate token
    generateToken();

    // Load admin data
    renderRoster();
    renderAttendanceLog();

    // Check student registration
    checkRegistration();
});

// ============================================
// Load face-api.js Models
// ============================================
async function loadFaceModels() {
    const loadingDiv = document.getElementById('model-loading');

    try {
        const MODEL_URL = 'https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@master/weights';

        console.log("Loading face recognition models...");

        await Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
            faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODEL_URL),
            faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]);

        faceModelsLoaded = true;
        loadingDiv.classList.add('hidden');
        console.log("Face recognition models loaded.");
    } catch (err) {
        console.error("Failed to load face models:", err);
        loadingDiv.innerHTML = '<span style="color:#ef4444">⚠ Face models failed to load — check internet</span>';
    }
}

// ============================================
// Profile Switching
// ============================================
function switchProfile(profile) {
    const adminBtn = document.getElementById('btn-profile-admin');
    const studentBtn = document.getElementById('btn-profile-student');
    const adminPanel = document.getElementById('panel-admin');
    const studentPanel = document.getElementById('panel-student');

    if (profile === 'admin') {
        adminBtn.className = 'profile-btn active-admin';
        studentBtn.className = 'profile-btn';
        adminPanel.classList.add('active');
        studentPanel.classList.remove('active');
        if (isListening) stopListening();
        renderRoster();
        renderAttendanceLog();
    } else {
        studentBtn.className = 'profile-btn active-student';
        adminBtn.className = 'profile-btn';
        studentPanel.classList.add('active');
        adminPanel.classList.remove('active');
        checkRegistration();
    }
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
function showToast(message, type = 'info') {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.className = 'toast toast-' + type + ' show';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

// ============================================
// ADMIN — Student Management
// ============================================
function addStudent() {
    const name = document.getElementById('student-name').value.trim();
    const roll = document.getElementById('student-roll').value.trim();
    if (!name || !roll) { showToast('Enter both name and roll number', 'error'); return; }

    const students = getStudents();
    if (students.some(s => s.roll.toLowerCase() === roll.toLowerCase())) {
        showToast('Roll number already exists', 'error'); return;
    }

    students.push({ id: Date.now().toString(), name, roll, addedAt: new Date().toISOString() });
    saveStudents(students);
    document.getElementById('student-name').value = '';
    document.getElementById('student-roll').value = '';
    renderRoster();
    showToast('Student added ✓', 'success');
}

function deleteStudent(id) {
    saveStudents(getStudents().filter(s => s.id !== id));
    renderRoster();
    showToast('Student removed', 'info');
}

function renderRoster() {
    const students = getStudents();
    const tbody = document.getElementById('roster-body');
    document.getElementById('roster-count').textContent = students.length;

    if (students.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-state">No students added yet</td></tr>';
        return;
    }
    tbody.innerHTML = students.map((s, i) => `
        <tr>
            <td>${i + 1}</td>
            <td>${esc(s.name)}</td>
            <td>${esc(s.roll)}</td>
            <td><button class="btn btn-danger btn-small" onclick="deleteStudent('${s.id}')">Delete</button></td>
        </tr>
    `).join('');
}

// ============================================
// ADMIN — Attendance Log
// ============================================
function renderAttendanceLog() {
    const today = new Date().toDateString();
    const todayRecords = getAttendance().filter(r => new Date(r.timestamp).toDateString() === today);
    const tbody = document.getElementById('attendance-body');
    document.getElementById('attendance-count').textContent = todayRecords.length;

    if (todayRecords.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No attendance records yet</td></tr>';
        return;
    }
    tbody.innerHTML = todayRecords.map(r => `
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
    showToast('Today\'s log cleared', 'info');
}

// ============================================
// STUDENT — Registration Check
// ============================================
function checkRegistration() {
    const reg = getMyRegistration();
    const registerCard = document.getElementById('card-register');
    const registeredCard = document.getElementById('card-registered');

    if (reg && getMyFaceDescriptor()) {
        registerCard.style.display = 'none';
        registeredCard.style.display = 'block';
        document.getElementById('reg-display-name').textContent = reg.name;
        document.getElementById('reg-display-roll').textContent = reg.roll;
        document.getElementById('reg-avatar').textContent = reg.name.charAt(0).toUpperCase();
    } else {
        registerCard.style.display = 'block';
        registeredCard.style.display = 'none';
    }
}

function unregisterStudent() {
    localStorage.removeItem(STORAGE_KEYS.REGISTRATION);
    localStorage.removeItem(STORAGE_KEYS.FACE_DESCRIPTOR);
    checkRegistration();
    showToast('Registration cleared', 'info');
}

// ============================================
// Face Camera — Shared logic for register & verify
// ============================================
async function startFaceCamera() {
    const video = document.getElementById('face-video');

    const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 320 } }
    });

    video.srcObject = stream;
    faceStream = stream;

    return new Promise(resolve => {
        video.onloadedmetadata = () => { video.play(); resolve(); };
    });
}

function stopFaceCamera() {
    if (faceStream) {
        faceStream.getTracks().forEach(t => t.stop());
        faceStream = null;
    }
    const video = document.getElementById('face-video');
    if (video) video.srcObject = null;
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
    if (faceReject) {
        faceReject(new Error('cancelled'));
        faceReject = null;
        faceResolve = null;
    }
}

// ============================================
// Face Registration — Capture face descriptor
// ============================================
async function startFaceRegistration() {
    const name = document.getElementById('reg-name').value.trim();
    const roll = document.getElementById('reg-roll').value.trim();
    const statusDiv = document.getElementById('reg-status');

    if (!name || !roll) { showToast('Enter your name and roll number', 'error'); return; }
    if (!faceModelsLoaded) { showToast('Face models still loading, please wait…', 'info'); return; }

    showFaceOverlay('Register Your Face', 'Position your face in the circle');

    try {
        await startFaceCamera();

        const video = document.getElementById('face-video');
        const faceStatusDiv = document.getElementById('face-status');
        faceStatusDiv.textContent = 'Looking for your face…';

        // Try to detect face for up to 15 seconds
        let descriptor = null;
        const startTime = Date.now();

        while (!descriptor && (Date.now() - startTime) < 15000) {
            const detection = await faceapi
                .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ scoreThreshold: 0.5 }))
                .withFaceLandmarks(true)
                .withFaceDescriptor();

            if (detection) {
                descriptor = detection.descriptor;
                faceStatusDiv.textContent = '✓ Face detected!';
                faceStatusDiv.style.color = '#10b981';
                document.querySelector('.face-video-wrap').classList.add('match');
            } else {
                faceStatusDiv.textContent = 'Move your face into the circle…';
                await sleep(300);
            }
        }

        if (!descriptor) {
            faceStatusDiv.textContent = '✗ No face detected. Try again.';
            faceStatusDiv.style.color = '#ef4444';
            await sleep(1500);
            hideFaceOverlay();
            statusDiv.className = 'status error';
            statusDiv.textContent = 'Face not detected — try again';
            return;
        }

        // Save everything
        saveMyRegistration({ name, roll, registeredAt: new Date().toISOString() });
        saveMyFaceDescriptor(descriptor);

        await sleep(1000);
        hideFaceOverlay();
        checkRegistration();
        showToast('✓ Face registered!', 'success');
        statusDiv.className = 'status success';
        statusDiv.textContent = 'Registration complete!';

    } catch (err) {
        console.error('Face registration error:', err);
        hideFaceOverlay();
        if (err.message !== 'cancelled') {
            statusDiv.className = 'status error';
            statusDiv.textContent = 'Error: ' + err.message;
            showToast('Registration failed', 'error');
        }
    }
}

// ============================================
// Face Verification — Compare with stored face
// ============================================
function verifyFace() {
    return new Promise(async (resolve, reject) => {
        faceResolve = resolve;
        faceReject = reject;

        const storedDescriptor = getMyFaceDescriptor();
        if (!storedDescriptor) {
            resolve({ match: false, reason: 'no_face_registered' });
            return;
        }

        if (!faceModelsLoaded) {
            resolve({ match: false, reason: 'models_not_loaded' });
            return;
        }

        showFaceOverlay('Verify Your Identity', 'Look at the camera to mark attendance');

        try {
            await startFaceCamera();

            const video = document.getElementById('face-video');
            const faceStatusDiv = document.getElementById('face-status');
            faceStatusDiv.textContent = 'Scanning your face…';

            // Try to detect and match face for up to 10 seconds
            const startTime = Date.now();
            let matched = false;

            while (!matched && (Date.now() - startTime) < 10000) {
                const detection = await faceapi
                    .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ scoreThreshold: 0.5 }))
                    .withFaceLandmarks(true)
                    .withFaceDescriptor();

                if (detection) {
                    const distance = faceapi.euclideanDistance(detection.descriptor, storedDescriptor);
                    console.log('Face match distance:', distance);

                    if (distance < 0.6) {
                        // MATCH!
                        matched = true;
                        faceStatusDiv.textContent = '✓ Face matched!';
                        faceStatusDiv.style.color = '#10b981';
                        document.querySelector('.face-video-wrap').classList.add('match');
                    } else {
                        faceStatusDiv.textContent = `Verifying… (${Math.round((1 - distance) * 100)}% match)`;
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
                faceStatusDiv.textContent = '✗ Face did not match';
                faceStatusDiv.style.color = '#ef4444';
                document.querySelector('.face-video-wrap').classList.add('no-match');
                await sleep(1500);
                hideFaceOverlay();
                resolve({ match: false, reason: 'no_match' });
            }

        } catch (err) {
            console.error('Face verification error:', err);
            hideFaceOverlay();
            if (err.message === 'cancelled') {
                resolve({ match: false, reason: 'cancelled' });
            } else {
                resolve({ match: false, reason: 'error', error: err.message });
            }
        }

        faceResolve = null;
        faceReject = null;
    });
}

// ============================================
// ADMIN — Transmitter (from v16)
// ============================================
document.getElementById('btn-broadcast').addEventListener('click', async () => {
    if (!ggwaveModule) { showToast("Audio engine still loading…", "info"); return; }

    try {
        if (!txAudioCtx) {
            txAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (txAudioCtx.state === 'suspended') await txAudioCtx.resume();

        const text = document.getElementById('tx-text').value.trim();
        const protocolName = document.getElementById('tx-protocol').value;
        if (!text) { showToast("Enter an attendance code first", "error"); return; }

        const statusDiv = document.getElementById('broadcast-status');
        const btn = document.getElementById('btn-broadcast');
        btn.disabled = true;
        statusDiv.className = 'status info';
        statusDiv.textContent = 'Broadcasting…';

        setTimeout(() => {
            try {
                if (!ggwaveInstanceTx) {
                    ggwaveInstanceTx = ggwaveModule.init(ggwaveModule.getDefaultParameters());
                }

                let protocolId = ggwaveModule.ProtocolId
                    ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_NORMAL || 3) : 3;
                if (protocolName === 'Ultrasound-Fast') {
                    protocolId = ggwaveModule.ProtocolId
                        ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST || 4) : 4;
                }

                const volume = parseInt(document.getElementById('tx-volume').value) || 10;
                const rawData = ggwaveModule.encode(ggwaveInstanceTx, text, protocolId, volume);

                const bufferCopy = new ArrayBuffer(rawData.byteLength);
                new rawData.constructor(bufferCopy).set(rawData);
                const floatData = new Float32Array(bufferCopy);

                const fadeSamples = Math.floor(txAudioCtx.sampleRate * 0.02);
                for (let i = 0; i < fadeSamples; i++) {
                    floatData[i] *= (i / fadeSamples);
                    floatData[floatData.length - 1 - i] *= (i / fadeSamples);
                }

                const buffer = txAudioCtx.createBuffer(1, floatData.length, txAudioCtx.sampleRate);
                buffer.getChannelData(0).set(floatData);
                const source = txAudioCtx.createBufferSource();
                source.buffer = buffer;
                source.connect(txAudioCtx.destination);
                source.onended = () => {
                    btn.disabled = false;
                    statusDiv.className = 'status success';
                    statusDiv.textContent = 'Broadcast complete ✓';
                    showToast('Attendance code broadcast!', 'success');
                };
                source.start(0);
            } catch (err) {
                btn.disabled = false;
                statusDiv.className = 'status error';
                statusDiv.textContent = 'Error: ' + err.message;
                console.error(err);
            }
        }, 50);
    } catch (err) {
        console.error("Broadcast error:", err);
    }
});

// ============================================
// STUDENT — Receiver (from v16)
// ============================================
document.getElementById('btn-listen').addEventListener('click', async () => {
    if (!ggwaveModule) { showToast("Audio engine still loading…", "info"); return; }

    const reg = getMyRegistration();
    if (!reg || !getMyFaceDescriptor()) {
        showToast("Register your face first", "error");
        return;
    }

    if (isListening) { stopListening(); return; }

    const listenBtn = document.getElementById('btn-listen');
    const listenStatus = document.getElementById('listen-status');

    try {
        console.log("Requesting microphone...");
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });

        if (!rxAudioCtx) {
            rxAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
            console.log("Rx AudioContext sampleRate:", rxAudioCtx.sampleRate);
        }
        if (rxAudioCtx.state === 'suspended') await rxAudioCtx.resume();

        if (!ggwaveInstanceRx) {
            ggwaveInstanceRx = ggwaveModule.init(ggwaveModule.getDefaultParameters());
            console.log("ggwave Rx instance initialized.");
        }

        const source = rxAudioCtx.createMediaStreamSource(stream);
        const processor = rxAudioCtx.createScriptProcessor(4096, 1, 1);
        const gainNode = rxAudioCtx.createGain();
        gainNode.gain.value = 0;

        source.connect(processor);
        processor.connect(gainNode);
        gainNode.connect(rxAudioCtx.destination);

        processor.onaudioprocess = function(e) {
            const inputData = e.inputBuffer.getChannelData(0);
            const bufferCopy = new ArrayBuffer(inputData.byteLength);
            new inputData.constructor(bufferCopy).set(inputData);
            const rawBytes = new Int8Array(bufferCopy);

            const res = ggwaveModule.decode(ggwaveInstanceRx, rawBytes);

            if (res && res.length > 0) {
                const decodedText = new TextDecoder("utf-8").decode(res);
                console.log("TOKEN RECEIVED:", decodedText);
                onTokenDetected(decodedText);
            }
        };

        isListening = true;
        rxStream = stream;
        rxSource = source;
        rxProcessor = processor;

        listenBtn.textContent = 'Stop Listening';
        listenBtn.className = 'btn btn-student-stop';
        listenStatus.className = 'status info';
        listenStatus.textContent = 'Listening for ultrasonic signal…';
        showToast('Microphone active', 'info');

    } catch (err) {
        console.error("Mic error:", err);
        showToast('Mic access failed', 'error');
        listenStatus.className = 'status error';
        listenStatus.textContent = 'Error: ' + err.message;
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
// Attendance Flow: Sound → Face Verify → Save
// ============================================
let isVerifying = false;

async function onTokenDetected(token) {
    if (isVerifying) {
        console.log("Already verifying, skip:", token);
        return;
    }
    isVerifying = true;
    console.log("Starting face verification for token:", token);

    const reg = getMyRegistration();
    if (!reg) { isVerifying = false; return; }

    // Pause mic listening during face verification to avoid conflicts
    // (both mic and camera need resources)

    try {
        // Trigger face verification
        const result = await verifyFace();
        console.log("Face verification result:", result);

        // Save attendance
        const record = {
            name: reg.name,
            roll: reg.roll,
            token: token,
            timestamp: new Date().toISOString(),
            faceMatch: result.match
        };

        const records = getAttendance();
        records.push(record);
        saveAttendance(records);
        console.log("Attendance saved:", record);

        // Update UI
        showAttendanceResult(token, result.match);

    } catch (err) {
        console.error("Verification flow error:", err);
        showToast('Verification error', 'error');
    }

    isVerifying = false;
}

function showAttendanceResult(token, faceMatch) {
    const tokenDisplay = document.getElementById('received-token');
    const labelDisplay = document.getElementById('received-label');
    const receivedBox = document.getElementById('received-box');
    const badge = document.getElementById('attendance-badge');
    const listenStatus = document.getElementById('listen-status');

    tokenDisplay.textContent = token;
    labelDisplay.textContent = (faceMatch ? '✓ Face verified' : '⚠ Face not verified') + ' at ' + new Date().toLocaleTimeString();
    receivedBox.className = 'received-box detected';
    badge.className = 'attendance-badge show';
    badge.textContent = faceMatch ? '✓ Attendance Marked' : '⚠ Marked (unverified)';

    listenStatus.className = 'status success';
    listenStatus.textContent = 'Attendance marked ✓';

    showToast(faceMatch ? '✓ Attendance marked!' : '⚠ Marked without face match', faceMatch ? 'success' : 'info');
}

// ============================================
// Utilities
// ============================================
function esc(text) {
    const d = document.createElement('div');
    d.textContent = text;
    return d.innerHTML;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
