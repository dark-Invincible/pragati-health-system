require("dotenv").config();
const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

// ===== GLOBAL STATE =====
let controllerState = {
  mode: "AUTO",
  forcedZone: "GREEN",
  frozen: false,
  sensorConnected: true
};

let currentPatient = null;
let patientDatabase = [];
let healthRecords = [];
let lastSample = null;
let lastPrescription = "No prescription yet. Doctor will review your vitals.";
let analysisTimer = null;

// ===== REALISTIC SENSOR DATA GENERATOR =====
function generateRealisticSensorData(zone = "GREEN") {
  const baseValues = {
    GREEN: { 
      hr: 75, spo2: 97, temp: 36.5, bp: [120, 80], 
      anxiety: 30, stress: 3.5, ecg: 1.2, gsr: 150 
    },
    YELLOW: { 
      hr: 105, spo2: 92, temp: 37.4, bp: [140, 90], 
      anxiety: 60, stress: 6.0, ecg: 1.8, gsr: 280 
    },
    RED: { 
      hr: 132, spo2: 85, temp: 38.9, bp: [160, 100], 
      anxiety: 88, stress: 8.5, ecg: 2.5, gsr: 420 
    }
  }[zone];

  const randomize = (val, variance) => {
    return +(val + (Math.random() - 0.5) * variance).toFixed(1);
  };

  const sample = {
    timestamp: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
    ts: Date.now(),
    hr: Math.max(50, Math.round(randomize(baseValues.hr, 8))),
    spo2: Math.max(80, Math.round(randomize(baseValues.spo2, 3))),
    temp: randomize(baseValues.temp, 0.5),
    bp: `${Math.round(randomize(baseValues.bp[0], 6))}/${Math.round(randomize(baseValues.bp[1], 4))}`,
    anxiety: Math.max(0, Math.min(100, Math.round(randomize(baseValues.anxiety, 10)))),
    stress: randomize(baseValues.stress, 1.2),
    ecg: randomize(baseValues.ecg, 0.3),
    gsr: Math.round(randomize(baseValues.gsr, 40)),
    zone,
    patientId: currentPatient?.id || null,
    patientName: currentPatient?.name || "Anonymous",
    sensorStatus: controllerState.sensorConnected ? "Connected" : "Simulated"
  };

  lastSample = sample;
  healthRecords.push(sample);
  
  // Keep only last 200 records in memory
  if (healthRecords.length > 200) {
    healthRecords.shift();
  }

  return sample;
}

// ===== BROADCAST FUNCTIONS =====
function broadcastSensorData(sample) {
  io.emit("sensor-data", sample);
  io.emit("doctor-data", sample);
}

function sendInitialState(socket) {
  if (lastSample) {
    socket.emit("sensor-data", lastSample);
    socket.emit("doctor-data", lastSample);
  }
  if (currentPatient) {
    socket.emit("current-patient", currentPatient);
  }
  socket.emit("controller-state", controllerState);
  socket.emit("freeze-state", controllerState.frozen);
  socket.emit("prescription", lastPrescription);
}

// ===== SOCKET.IO HANDLERS =====
io.on("connection", (socket) => {
  console.log(`✅ Client connected: ${socket.id}`);
  sendInitialState(socket);

  // PATIENT REGISTRATION
  socket.on("register-patient", (data) => {
    const patient = {
      id: `PAT${Date.now()}`,
      name: data.name,
      age: data.age,
      gender: data.gender,
      contact: data.contact,
      bloodGroup: data.bloodGroup || "N/A",
      registeredAt: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
      status: "Active"
    };

    currentPatient = patient;
    patientDatabase.push(patient);
    
    io.emit("patient-registered", patient);
    io.emit("current-patient", patient);
    
    console.log(`👤 Patient registered: ${patient.name}`);
  });

  // CONTROLLER: Set Mode
  socket.on("set-mode", (mode) => {
    if (["AUTO", "MANUAL"].includes(mode)) {
      controllerState.mode = mode;
      io.emit("mode-changed", mode);
      console.log(`⚙️ Mode changed to: ${mode}`);
    }
  });

  // CONTROLLER: Set Zone
  socket.on("set-zone", (zone) => {
    if (["GREEN", "YELLOW", "RED"].includes(zone)) {
      controllerState.forcedZone = zone;
      io.emit("zone-changed", zone);
      console.log(`🎯 Zone forced to: ${zone}`);
    }
  });

  // CONTROLLER: Freeze/Unfreeze
  socket.on("set-freeze", (frozen) => {
    controllerState.frozen = frozen;
    io.emit("freeze-state", frozen);
    
    // If system is frozen, stop any running analysis
    if (frozen && analysisTimer) {
      clearInterval(analysisTimer);
      analysisTimer = null;
      io.emit("analysis-stopped");
    }
    
    console.log(`❄️ System ${frozen ? 'FROZEN' : 'ACTIVE'}`);
  });

  // CONTROLLER: Toggle Sensor Connection
  socket.on("toggle-sensor", (connected) => {
    controllerState.sensorConnected = connected;
    io.emit("sensor-status", connected);
    console.log(`🔌 Sensor ${connected ? 'CONNECTED' : 'DISCONNECTED'}`);
  });

  // START HEALTH ANALYSIS (20 seconds with data every 2 seconds)
  socket.on("start-analysis", () => {
    // Check if system is frozen
    if (controllerState.frozen) {
      socket.emit("analysis-blocked", "❄️ System is frozen by controller");
      return;
    }

    // Check if patient is registered
    if (!currentPatient) {
      socket.emit("analysis-blocked", "⚠️ Please register patient first");
      return;
    }

    // Check if analysis is already running
    if (analysisTimer) {
      socket.emit("analysis-blocked", "⏳ Analysis already in progress");
      return;
    }

    const zone = controllerState.forcedZone;
    let dataCount = 0;
    const totalDuration = 20000; // 20 seconds
    const dataInterval = 2000;   // Data every 2 seconds
    const totalDataPoints = totalDuration / dataInterval; // 10 data points

    io.emit("analysis-started", { duration: 20, zone: zone });
    console.log(`📊 Health analysis started - ${zone} zone - 20 seconds`);

    // Send data every 2 seconds
    analysisTimer = setInterval(() => {
      dataCount++;

      // Generate and broadcast sensor data
      const sample = generateRealisticSensorData(zone);
      broadcastSensorData(sample);
      
      console.log(`📡 Data point ${dataCount}/${totalDataPoints} sent`);

      // Stop after 20 seconds (10 data points)
      if (dataCount >= totalDataPoints) {
        clearInterval(analysisTimer);
        analysisTimer = null;
        io.emit("analysis-complete");
        console.log("✅ Health analysis completed");
      }
    }, dataInterval);
  });

  // STOP ANALYSIS (Manual stop by user)
  socket.on("stop-analysis", () => {
    if (analysisTimer) {
      clearInterval(analysisTimer);
      analysisTimer = null;
      io.emit("analysis-stopped");
      console.log("⏹️ Analysis stopped by user");
    }
  });

  // MANUAL DATA INJECTION (Controller only)
  socket.on("manual-data", (data) => {
    const sample = {
      timestamp: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
      ts: Date.now(),
      hr: data.hr || 75,
      spo2: data.spo2 || 97,
      temp: data.temp || 36.5,
      bp: data.bp || "120/80",
      anxiety: data.anxiety || 30,
      stress: data.stress || 3.5,
      ecg: data.ecg || 1.2,
      gsr: data.gsr || 150,
      zone: data.zone || "GREEN",
      patientId: currentPatient?.id || null,
      patientName: currentPatient?.name || "Anonymous",
      sensorStatus: "Manual"
    };

    lastSample = sample;
    healthRecords.push(sample);
    broadcastSensorData(sample);
    
    console.log("💉 Manual data injected");
  });

  // DOCTOR: Send Prescription
  socket.on("doctor-prescription", (prescription) => {
    if (prescription && prescription.trim()) {
      lastPrescription = prescription;
      io.emit("prescription", prescription);
      console.log("📝 Prescription sent");
    }
  });

  // DOCTOR: Video Call
  socket.on("doctor-call", (link) => {
    io.emit("doctor-call", link || "https://meet.google.com/new");
    console.log("📞 Video call initiated");
  });

  // DATABASE QUERIES
  socket.on("get-patients", () => {
    socket.emit("patients-list", patientDatabase);
  });

  socket.on("get-records", () => {
    socket.emit("records-list", healthRecords);
  });

  socket.on("disconnect", () => {
    console.log(`❌ Client disconnected: ${socket.id}`);
  });
});

// ===== HTTP ENDPOINTS =====
app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    controller: controllerState,
    currentPatient: currentPatient,
    totalPatients: patientDatabase.length,
    totalRecords: healthRecords.length,
    lastSample: lastSample
  });
});

app.get("/api/patients", (req, res) => res.json(patientDatabase));
app.get("/api/records", (req, res) => res.json(healthRecords));

// ===== START SERVER =====
server.listen(PORT, () => {
  console.log("\n" + "=".repeat(60));
  console.log("🤖 PRAGATI AI NURSE SYSTEM - STARTED");
  console.log("=".repeat(60));
  console.log(`🌐 Server: http://localhost:${PORT}`);
  console.log(`📝 Registration: http://localhost:${PORT}`);
  console.log(`📊 Patient Dashboard: http://localhost:${PORT}/main.html`);
  console.log(`👨‍⚕️ Doctor: http://localhost:${PORT}/doctor.html`);
  console.log(`🎛️ Controller: http://localhost:${PORT}/controller.html`);
  console.log(`💾 Database: http://localhost:${PORT}/database.html`);
  console.log("=".repeat(60));
  console.log("📡 Data streams ONLY when 'Start Analysis' is clicked");
  console.log("⏱️  Analysis duration: 20 seconds (10 data points)");
  console.log("=".repeat(60) + "\n");
});
