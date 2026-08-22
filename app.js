// ============================================
// Ultrasonic Attendance — Phase 1 App Logic
// Ported from working v16 ggwave hardware test
// ============================================

// ---- ggwave state ----
let ggwaveModule = null;
let ggwaveInstanceTx = null;
let ggwaveInstanceRx = null;

// ---- Audio contexts (created on first user interaction) ----
let txAudioCtx = null;
let rxAudioCtx = null;

// ---- Receiver state ----
let isListening = false;
let rxStream = null;
let rxProcessor = null;
let rxSource = null;

// ============================================
// Initialize ggwave WASM module on page load
// ============================================
window.addEventListener('load', () => {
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

    // Generate a random attendance token on load
    generateToken();
});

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

        // Stop listening if switching away from student
        if (isListening) {
            stopListening();
        }
    } else {
        studentBtn.className = 'profile-btn active-student';
        adminBtn.className = 'profile-btn';
        studentPanel.classList.add('active');
        adminPanel.classList.remove('active');
    }
}

// ============================================
// Token Generator
// ============================================
function generateToken() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars (0/O, 1/I)
    let token = '';
    for (let i = 0; i < 4; i++) {
        token += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    const txInput = document.getElementById('tx-text');
    if (txInput) txInput.value = token;
}

// ============================================
// Toast Notification (replaces alert())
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
// ADMIN — Transmitter Logic (from v16)
// ============================================
document.getElementById('btn-broadcast').addEventListener('click', async () => {
    if (!ggwaveModule) {
        showToast("Audio engine still loading…", "info");
        return;
    }

    try {
        // Create AudioContext on first user interaction (browser policy)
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

        // Yield to browser so UI updates before encoding (can briefly block)
        setTimeout(() => {
            try {
                // Initialize ggwave Tx instance if needed
                if (!ggwaveInstanceTx) {
                    const parameters = ggwaveModule.getDefaultParameters();
                    ggwaveInstanceTx = ggwaveModule.init(parameters);
                }

                // Map protocol name to ggwave protocol ID
                // Ultrasound-Normal (id 3) = slower but best range
                // Ultrasound-Fast (id 4) = faster but shorter range
                let protocolId = ggwaveModule.ProtocolId
                    ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_NORMAL || 3)
                    : 3;

                if (protocolName === 'Ultrasound-Fast') {
                    protocolId = ggwaveModule.ProtocolId
                        ? (ggwaveModule.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST || 4)
                        : 4;
                }

                // Encode — volume from slider. Sweet spot is ~8-12:
                // Higher = more speaker distortion = MORE audible harmonics
                // Lower = less range but less audible.
                const volume = parseInt(document.getElementById('tx-volume').value) || 10;
                const rawData = ggwaveModule.encode(ggwaveInstanceTx, text, protocolId, volume);

                // Copy to a new buffer (WASM memory can be invalidated)
                const bufferCopy = new ArrayBuffer(rawData.byteLength);
                new rawData.constructor(bufferCopy).set(rawData);
                const floatData = new Float32Array(bufferCopy);

                // 20ms fade-in/out to eliminate speaker pop/click artifacts
                const fadeSamples = Math.floor(txAudioCtx.sampleRate * 0.02);
                for (let i = 0; i < fadeSamples; i++) {
                    floatData[i] *= (i / fadeSamples);
                    floatData[floatData.length - 1 - i] *= (i / fadeSamples);
                }

                // Play the encoded waveform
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

    if (isListening) {
        stopListening();
        return;
    }

    const listenBtn = document.getElementById('btn-listen');
    const listenStatus = document.getElementById('listen-status');

    try {
        console.log("Requesting microphone permissions...");
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                // Disable all processing — critical for ultrasonic detection (from v16)
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
            }
        });

        console.log("Microphone access granted.");

        // Create AudioContext on first user interaction
        if (!rxAudioCtx) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            rxAudioCtx = new AudioContext();
            console.log("Receiver AudioContext initialized. Sample Rate:", rxAudioCtx.sampleRate);
        }

        if (rxAudioCtx.state === 'suspended') {
            await rxAudioCtx.resume();
        }

        // Initialize ggwave Rx instance if needed
        if (!ggwaveInstanceRx) {
            try {
                const parameters = ggwaveModule.getDefaultParameters();
                ggwaveInstanceRx = ggwaveModule.init(parameters);
                console.log("ggwave instance initialized for Receiver.");
            } catch (initErr) {
                showToast("Receiver init failed: " + initErr.message, "error");
                throw initErr;
            }
        }

        const source = rxAudioCtx.createMediaStreamSource(stream);

        // ScriptProcessorNode with 4096 buffer — proven reliable in v16
        const processor = rxAudioCtx.createScriptProcessor(4096, 1, 1);

        // Mute output to prevent microphone feedback loop
        const gainNode = rxAudioCtx.createGain();
        gainNode.gain.value = 0;

        source.connect(processor);
        processor.connect(gainNode);
        gainNode.connect(rxAudioCtx.destination);

        processor.onaudioprocess = function(e) {
            const inputData = e.inputBuffer.getChannelData(0);

            // Pass Float32 bytes as Int8Array to ggwave decode (from v16)
            const bufferCopy = new ArrayBuffer(inputData.byteLength);
            new inputData.constructor(bufferCopy).set(inputData);
            const rawBytes = new Int8Array(bufferCopy);

            let res = ggwaveModule.decode(ggwaveInstanceRx, rawBytes);

            if (res && res.length > 0) {
                const decodedText = new TextDecoder("utf-8").decode(res);
                console.log("Attendance token received:", decodedText);
                onAttendanceReceived(decodedText);
            }
        };

        // Store refs for cleanup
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

// ---- Stop listening & cleanup ----
function stopListening() {
    if (rxProcessor) {
        rxProcessor.disconnect();
        rxProcessor = null;
    }
    if (rxSource) {
        rxSource.disconnect();
        rxSource = null;
    }
    if (rxStream) {
        rxStream.getTracks().forEach(track => track.stop());
        rxStream = null;
    }
    isListening = false;

    const listenBtn = document.getElementById('btn-listen');
    const listenStatus = document.getElementById('listen-status');
    listenBtn.textContent = 'Start Listening';
    listenBtn.className = 'btn btn-student';
    listenStatus.className = 'status';
    listenStatus.textContent = '';

    console.log("Stopped listening.");
}

// ---- Handle successful attendance detection ----
function onAttendanceReceived(token) {
    const tokenDisplay = document.getElementById('received-token');
    const labelDisplay = document.getElementById('received-label');
    const receivedBox = document.getElementById('received-box');
    const badge = document.getElementById('attendance-badge');
    const listenStatus = document.getElementById('listen-status');

    // Update the display
    tokenDisplay.textContent = token;
    labelDisplay.textContent = 'Token received at ' + new Date().toLocaleTimeString();
    receivedBox.className = 'received-box detected';

    // Show the attendance badge with animation
    badge.className = 'attendance-badge show';

    listenStatus.className = 'status success';
    listenStatus.textContent = 'Signal detected ✓';

    showToast('✓ Attendance marked!', 'success');
}
