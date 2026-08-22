// ============================================
// Ultrasonic Attendance — Phase 2 App Logic
// ggwave + WebAuthn Biometric + Student Management
// Storage: localStorage (swap to Firebase in Phase 3)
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

// ============================================
// Initialize on page load
// ============================================
window.addEventListener('load', () => {
    // Load ggwave WASM
    if (typeof ggwave_factory !== 'undefined') {
        ggwave_factory().then(function(module) {
            ggwaveModule = module;
            console.log("ggwave WebAssembly module loaded successfully.");
        }).catch(err => {
            console.error("Failed to load ggwave module:", err);
            showToast("Failed to load audio engine", "error");
        });
    } else {
        console.error("ggwave_factory is not defined.");
        showToast("Audio engine failed to load", "error");
    }

    // Generate attendance token
    generateToken();

    // Load admin data
    renderRoster();
    renderAttendanceLog();

    // Check student registration
    checkRegistration();
});

// ============================================
// Storage Helpers (localStorage — easy to swap to Firebase later)
// ============================================
const STORAGE_KEYS = {
    STUDENTS: 'ua_students',
    ATTENDANCE: 'ua_attendance',
    REGISTRATION: 'ua_my_registration',
    CREDENTIAL: 'ua_my_credential'
};

function getStudents() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.STUDENTS) || '[]');
}

function saveStudents(students) {
    localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(students));
}

function getAttendance() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.ATTENDANCE) || '[]');
}

function saveAttendance(records) {
    localStorage.setItem(STORAGE_KEYS.ATTENDANCE, JSON.stringify(records));
}

function getMyRegistration() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.REGISTRATION) || 'null');
}

function saveMyRegistration(reg) {
    localStorage.setItem(STORAGE_KEYS.REGISTRATION, JSON.stringify(reg));
}

function getMyCredential() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.CREDENTIAL) || 'null');
}

function saveMyCredential(cred) {
    localStorage.setItem(STORAGE_KEYS.CREDENTIAL, JSON.stringify(cred));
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
    for (let i = 0; i < 4; i++) {
        token += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    const txInput = document.getElementById('tx-text');
    if (txInput) txInput.value = token;
}

// ============================================
// Toast Notification
// ============================================
let toastTimer = null;

function showToast(message, type = 'info') {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.className = 'toast toast-' + type + ' show';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

// ============================================
// ADMIN — Student Management
// ============================================
function addStudent() {
    const nameInput = document.getElementById('student-name');
    const rollInput = document.getElementById('student-roll');
    const name = nameInput.value.trim();
    const roll = rollInput.value.trim();

    if (!name || !roll) {
        showToast('Enter both name and roll number', 'error');
        return;
    }

    const students = getStudents();

    // Check for duplicate roll number
    if (students.some(s => s.roll.toLowerCase() === roll.toLowerCase())) {
        showToast('Roll number already exists', 'error');
        return;
    }

    students.push({
        id: Date.now().toString(),
        name: name,
        roll: roll,
        addedAt: new Date().toISOString()
    });

    saveStudents(students);
    nameInput.value = '';
    rollInput.value = '';
    renderRoster();
    showToast('Student added ✓', 'success');
}

function deleteStudent(id) {
    let students = getStudents();
    students = students.filter(s => s.id !== id);
    saveStudents(students);
    renderRoster();
    showToast('Student removed', 'info');
}

function renderRoster() {
    const students = getStudents();
    const tbody = document.getElementById('roster-body');
    const countBadge = document.getElementById('roster-count');

    countBadge.textContent = students.length;

    if (students.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No students added yet</td></tr>';
        return;
    }

    tbody.innerHTML = students.map((s, i) => `
        <tr>
            <td>${i + 1}</td>
            <td>${escapeHtml(s.name)}</td>
            <td>${escapeHtml(s.roll)}</td>
            <td>${s.addedAt ? new Date(s.addedAt).toLocaleDateString() : '—'}</td>
            <td><button class="btn btn-danger btn-small" onclick="deleteStudent('${s.id}')">Delete</button></td>
        </tr>
    `).join('');
}

// ============================================
// ADMIN — Attendance Log
// ============================================
function renderAttendanceLog() {
    const records = getAttendance();
    const tbody = document.getElementById('attendance-body');
    const countBadge = document.getElementById('attendance-count');

    // Filter today's records
    const today = new Date().toDateString();
    const todayRecords = records.filter(r => new Date(r.timestamp).toDateString() === today);

    countBadge.textContent = todayRecords.length;

    if (todayRecords.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No attendance records yet</td></tr>';
        return;
    }

    tbody.innerHTML = todayRecords.map(r => `
        <tr>
            <td>${escapeHtml(r.name)}</td>
            <td>${escapeHtml(r.roll)}</td>
            <td><strong>${escapeHtml(r.token)}</strong></td>
            <td>${new Date(r.timestamp).toLocaleTimeString()}</td>
            <td>${r.verified ? '✅' : '❌'}</td>
        </tr>
    `).join('');
}

function clearAttendanceLog() {
    const records = getAttendance();
    const today = new Date().toDateString();
    // Keep records from other days, clear today's
    const filtered = records.filter(r => new Date(r.timestamp).toDateString() !== today);
    saveAttendance(filtered);
    renderAttendanceLog();
    showToast('Today\'s log cleared', 'info');
}

// ============================================
// STUDENT — Registration
// ============================================
function checkRegistration() {
    const reg = getMyRegistration();
    const registerCard = document.getElementById('card-register');
    const registeredCard = document.getElementById('card-registered');

    if (reg) {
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

async function registerStudent() {
    const nameInput = document.getElementById('reg-name');
    const rollInput = document.getElementById('reg-roll');
    const statusDiv = document.getElementById('reg-status');
    const name = nameInput.value.trim();
    const roll = rollInput.value.trim();

    if (!name || !roll) {
        showToast('Enter your name and roll number', 'error');
        return;
    }

    statusDiv.className = 'status info';
    statusDiv.textContent = 'Requesting biometric…';

    try {
        // Try WebAuthn registration
        const credential = await createWebAuthnCredential(name, roll);

        // Save registration locally
        saveMyRegistration({ name, roll, registeredAt: new Date().toISOString() });
        saveMyCredential(credential);

        checkRegistration();
        showToast('✓ Registered successfully!', 'success');
        statusDiv.className = 'status success';
        statusDiv.textContent = 'Registration complete!';
    } catch (err) {
        console.error('Registration error:', err);

        if (err.name === 'NotAllowedError') {
            // User cancelled biometric — fall back to simple registration
            saveMyRegistration({ name, roll, registeredAt: new Date().toISOString() });
            saveMyCredential({ type: 'simple', verified: true });

            checkRegistration();
            showToast('✓ Registered (without biometric)', 'info');
            statusDiv.className = 'status info';
            statusDiv.textContent = 'Registered without biometric';
        } else if (err.name === 'NotSupportedError' || err.message.includes('not supported')) {
            // WebAuthn not supported — register without biometric
            saveMyRegistration({ name, roll, registeredAt: new Date().toISOString() });
            saveMyCredential({ type: 'simple', verified: true });

            checkRegistration();
            showToast('✓ Registered (biometric not available)', 'info');
            statusDiv.className = 'status info';
            statusDiv.textContent = 'Biometric not available on this device';
        } else {
            statusDiv.className = 'status error';
            statusDiv.textContent = 'Error: ' + err.message;
            showToast('Registration failed', 'error');
        }
    }
}

function unregisterStudent() {
    localStorage.removeItem(STORAGE_KEYS.REGISTRATION);
    localStorage.removeItem(STORAGE_KEYS.CREDENTIAL);
    checkRegistration();
    showToast('Registration cleared', 'info');
}

// ============================================
// WebAuthn — Biometric Helpers
// ============================================

// Check if WebAuthn is available
function isWebAuthnAvailable() {
    return window.PublicKeyCredential !== undefined &&
           typeof window.PublicKeyCredential === 'function';
}

// Create a new credential (registration)
async function createWebAuthnCredential(name, roll) {
    if (!isWebAuthnAvailable()) {
        throw new Error('WebAuthn not supported on this device');
    }

    // Generate a random user ID
    const userId = new Uint8Array(16);
    crypto.getRandomValues(userId);

    // Generate a random challenge
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);

    const createOptions = {
        publicKey: {
            rp: {
                name: "Ultrasonic Attendance",
                id: window.location.hostname
            },
            user: {
                id: userId,
                name: roll,
                displayName: name
            },
            challenge: challenge,
            pubKeyCredParams: [
                { alg: -7, type: "public-key" },   // ES256
                { alg: -257, type: "public-key" }  // RS256
            ],
            authenticatorSelection: {
                authenticatorAttachment: "platform",  // Use device's built-in biometric
                userVerification: "required",          // MUST verify with biometric
                residentKey: "preferred"
            },
            timeout: 60000,
            attestation: "none"
        }
    };

    const credential = await navigator.credentials.create(createOptions);

    // Store the credential ID for later verification
    return {
        type: 'webauthn',
        credentialId: arrayBufferToBase64(credential.rawId),
        verified: true
    };
}

// Verify identity using stored credential (authentication)
async function verifyWebAuthn() {
    const stored = getMyCredential();

    if (!stored || stored.type !== 'webauthn') {
        // No WebAuthn credential — skip biometric, just confirm
        return true;
    }

    if (!isWebAuthnAvailable()) {
        return true; // Graceful degradation
    }

    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);

    const getOptions = {
        publicKey: {
            challenge: challenge,
            allowCredentials: [{
                id: base64ToArrayBuffer(stored.credentialId),
                type: "public-key",
                transports: ["internal"]
            }],
            userVerification: "required",  // Force biometric
            timeout: 60000
        }
    };

    const assertion = await navigator.credentials.get(getOptions);
    return assertion !== null;
}

// ArrayBuffer <-> Base64 helpers
function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function base64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
}

// ============================================
// ADMIN — Transmitter Logic (from v16)
// ============================================
document.getElementById('btn-broadcast').addEventListener('click', async () => {
    if (!ggwaveModule) {
        showToast("Audio engine still loading…", "info");
        return;
    }

    try {
        if (!txAudioCtx) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            txAudioCtx = new AudioContext();
        }
        if (txAudioCtx.state === 'suspended') {
            await txAudioCtx.resume();
        }

        const text = document.getElementById('tx-text').value.trim();
        const protocolName = document.getElementById('tx-protocol').value;

        if (!text) {
            showToast("Enter an attendance code first", "error");
            return;
        }

        const statusDiv = document.getElementById('broadcast-status');
        const btn = document.getElementById('btn-broadcast');

        btn.disabled = true;
        statusDiv.className = 'status info';
        statusDiv.textContent = 'Broadcasting…';

        setTimeout(() => {
            try {
                if (!ggwaveInstanceTx) {
                    const parameters = ggwaveModule.getDefaultParameters();
                    ggwaveInstanceTx = ggwaveModule.init(parameters);
                }

                // Map protocol
                let protocolId = ggwaveModule.ProtocolId
                    ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_NORMAL || 3)
                    : 3;

                if (protocolName === 'Ultrasound-Fast') {
                    protocolId = ggwaveModule.ProtocolId
                        ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST || 4)
                        : 4;
                }

                // Volume from slider
                const volume = parseInt(document.getElementById('tx-volume').value) || 10;
                const rawData = ggwaveModule.encode(ggwaveInstanceTx, text, protocolId, volume);

                const bufferCopy = new ArrayBuffer(rawData.byteLength);
                new rawData.constructor(bufferCopy).set(rawData);
                const floatData = new Float32Array(bufferCopy);

                // 20ms fade-in/out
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
                showToast('Broadcast failed', 'error');
                console.error(err);
            }
        }, 50);

    } catch (err) {
        console.error("Error during broadcast:", err);
        showToast('Broadcast error', 'error');
    }
});

// ============================================
// STUDENT — Receiver Logic (from v16)
// ============================================
document.getElementById('btn-listen').addEventListener('click', async () => {
    if (!ggwaveModule) {
        showToast("Audio engine still loading…", "info");
        return;
    }

    // Check registration first
    const reg = getMyRegistration();
    if (!reg) {
        showToast("Register your device first", "error");
        return;
    }

    if (isListening) {
        stopListening();
        return;
    }

    const listenBtn = document.getElementById('btn-listen');
    const listenStatus = document.getElementById('listen-status');

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
            }
        });

        if (!rxAudioCtx) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            rxAudioCtx = new AudioContext();
        }

        if (rxAudioCtx.state === 'suspended') {
            await rxAudioCtx.resume();
        }

        if (!ggwaveInstanceRx) {
            const parameters = ggwaveModule.getDefaultParameters();
            ggwaveInstanceRx = ggwaveModule.init(parameters);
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

            let res = ggwaveModule.decode(ggwaveInstanceRx, rawBytes);

            if (res && res.length > 0) {
                const decodedText = new TextDecoder("utf-8").decode(res);
                console.log("Attendance token received:", decodedText);
                // Trigger biometric verification!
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
        showToast('Microphone active — listening', 'info');

    } catch (err) {
        console.error("Error accessing microphone:", err);
        showToast('Mic access failed — use HTTPS or localhost', 'error');
        listenStatus.className = 'status error';
        listenStatus.textContent = 'Error: ' + err.message;
    }
});

function stopListening() {
    if (rxProcessor) { rxProcessor.disconnect(); rxProcessor = null; }
    if (rxSource) { rxSource.disconnect(); rxSource = null; }
    if (rxStream) { rxStream.getTracks().forEach(t => t.stop()); rxStream = null; }
    isListening = false;

    const listenBtn = document.getElementById('btn-listen');
    const listenStatus = document.getElementById('listen-status');
    listenBtn.textContent = 'Start Listening';
    listenBtn.className = 'btn btn-student';
    listenStatus.className = 'status';
    listenStatus.textContent = '';
}

// ============================================
// Attendance Flow: Sound Detected → Biometric → Save
// ============================================
let isVerifying = false; // Prevent multiple simultaneous verifications

async function onTokenDetected(token) {
    if (isVerifying) {
        console.log("Already verifying, skipping duplicate token:", token);
        return;
    }
    isVerifying = true;
    console.log("Token detected:", token, "— starting verification flow");

    const reg = getMyRegistration();
    if (!reg) {
        console.warn("No registration found, cannot mark attendance");
        isVerifying = false;
        return;
    }

    const overlay = document.getElementById('bio-overlay');
    const bioStatus = document.getElementById('bio-status');

    // Show biometric overlay
    overlay.classList.add('show');
    bioStatus.textContent = 'Waiting for verification…';
    bioStatus.style.color = '';

    let verified = false;

    try {
        // Trigger the phone's Face ID / Fingerprint
        console.log("Triggering WebAuthn verification...");
        verified = await verifyWebAuthn();
        console.log("WebAuthn result:", verified);

        bioStatus.textContent = '✓ Verified!';
        bioStatus.style.color = '#10b981';

    } catch (err) {
        console.error('Biometric verification error:', err.name, err.message);

        if (err.name === 'NotAllowedError') {
            // User deliberately cancelled — still mark but as unverified
            bioStatus.textContent = '⚠ Cancelled — marking as unverified';
            bioStatus.style.color = '#f59e0b';
        } else {
            // Biometric unavailable or failed — mark as unverified
            bioStatus.textContent = '⚠ Biometric unavailable — marking anyway';
            bioStatus.style.color = '#f59e0b';
        }
        verified = false;
    }

    // ALWAYS save attendance record (verified or not)
    const record = {
        name: reg.name,
        roll: reg.roll,
        token: token,
        timestamp: new Date().toISOString(),
        verified: verified
    };

    const records = getAttendance();
    records.push(record);
    saveAttendance(records);
    console.log("Attendance saved:", record);

    // Wait a moment so user sees the status, then update UI
    await new Promise(resolve => setTimeout(resolve, 1200));

    overlay.classList.remove('show');
    onAttendanceMarked(token, verified);

    // Reset AFTER everything is done
    isVerifying = false;
    console.log("Verification flow complete, ready for next token");
}

function onAttendanceMarked(token, verified) {
    const tokenDisplay = document.getElementById('received-token');
    const labelDisplay = document.getElementById('received-label');
    const receivedBox = document.getElementById('received-box');
    const badge = document.getElementById('attendance-badge');
    const listenStatus = document.getElementById('listen-status');

    tokenDisplay.textContent = token;
    labelDisplay.textContent = (verified ? 'Verified' : 'Unverified') + ' at ' + new Date().toLocaleTimeString();
    receivedBox.className = 'received-box detected';
    badge.className = 'attendance-badge show';
    badge.textContent = verified ? '✓ Attendance Marked' : '⚠ Marked (unverified)';

    listenStatus.className = 'status success';
    listenStatus.textContent = 'Attendance marked ✓';

    showToast(verified ? '✓ Attendance marked!' : '⚠ Attendance marked (unverified)', verified ? 'success' : 'info');
}

// ============================================
// Utility
// ============================================
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}
