const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

app.use(express.json());

// ÇÖKMEYİ ENGELLEME ZIRHI
process.on('uncaughtException', (err) => console.log('Hata bastırıldı:', err.message));
process.on('unhandledRejection', (reason) => console.log('Promise hatası bastırıldı:', reason));

// BELLEKTE VERİ TUTMA (Kalıcılık Zırhı)
if (!global.botData) {
    if (fs.existsSync(DATA_FILE)) {
        try {
            global.botData = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        } catch (e) {
            global.botData = { tokens: [], messages: [], selectedTarget: "", prefix: "", currentIndex: 0 };
        }
    } else {
        global.botData = { tokens: [], messages: [], selectedTarget: "", prefix: "", currentIndex: 0 };
        fs.writeFileSync(DATA_FILE, JSON.stringify(global.botData, null, 2));
    }
}

function loadData() {
    return global.botData;
}

function saveData(newData) {
    global.botData = { ...global.botData, ...newData };
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify(global.botData, null, 2));
    } catch (e) {
        console.log("Dosya yazma hatası yoksayıldı.");
    }
}

let isRunning = false;
let botInterval = null;
let lastLogs = [];

function addLog(msg) {
    const time = new Date().toLocaleTimeString();
    lastLogs.unshift(`[${time}] ${msg}`);
    if (lastLogs.length > 20) lastLogs.pop();
}

// KEEP ALIVE
setInterval(() => {
    fetch(`http://localhost:${PORT}/ping`).catch(() => {});
    if (process.env.RAILWAY_STATIC_URL) {
        const url = process.env.RAILWAY_STATIC_URL.startsWith('http') ? process.env.RAILWAY_STATIC_URL : `https://${process.env.RAILWAY_STATIC_URL}`;
        fetch(`${url}/ping`).catch(() => {});
    }
}, 10000);

app.get('/ping', (req, res) => res.send('ALIVE'));
app.get('/api/data', (req, res) => res.json(loadData()));
app.get('/api/logs', (req, res) => res.json({ logs: lastLogs }));
app.post('/api/save', (req, res) => {
    saveData(req.body);
    res.json({ status: 'ok', data: loadData() });
});
app.get('/api/status', (req, res) => res.json({ isRunning }));

// 401 HATASINI ENGELLEYEN ARINDIRILMIŞ HEADERS MANTIĞI
function getDiscordHeaders(token) {
    // Tokenın sağındaki solundaki tüm gizli boşlukları, \r ve \n karakterlerini tamamen kazır
    let cleanToken = token.replace(/[\r\n\t]/g, '').trim();

    return {
        'Authorization': cleanToken,
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7',
        'X-Super-Properties': 'eyJvcyI6IldpbmRvd3MiLCJicm93c2VyIjoiQ2hyb21lIiwiZGV2aWNlIjoiIiwic3lzdGVtX2xvY2FsZSI6InRyLVRSIiwiYnJvd3Nlcl91c2VyX2FnZW50IjoiTW96aWxsYS81LjAgKFdpbmRvd3MgTlQgMTAuMDsgV2luNjQ7IHg2NCkgQXBwbGVXZWJLaXQvNTM3LjM2IChLSFRNTCwgbGlrZSBHZWNrbykgQ2hyb21lLzEyMC4wLjAuMCBTYWZhcmkvNTM3LjM2IiwiYnJvd3Nlcl92ZXJzaW9uIjoiMTIwLjAuMC4wIiwib3NfdmVyc2lvbiI6IjEwIn0=',
        'Referer': 'https://discord.com/channels/@me'
    };
}

// KANALLARI ÇEKME
app.get('/api/fetch-targets', async (req, res) => {
    const data = loadData();
    let targets = [];
    addLog("Discord'dan kanallar taranıyor...");

    if (!data.tokens || data.tokens.length === 0) {
        addLog("HATA: Kayıtlı token bulunamadı!");
        return res.json([]);
    }

    for (let token of data.tokens) {
        if (!token.trim()) continue;
        try {
            const headers = getDiscordHeaders(token);
            const guildRes = await fetch('https://discord.com/api/v9/users/@me/guilds', { headers });
            
            if (guildRes.ok) {
                const guilds = await guildRes.json();
                for (let g of guilds) {
                    try {
                        const channelRes = await fetch(`https://discord.com/api/v9/guilds/${g.id}/channels`, { headers });
                        if (channelRes.ok) {
                            const channels = await channelRes.json();
                            channels.filter(c => c.type === 0).forEach(c => {
                                targets.push({ id: c.id, name: `[${g.name}] #${c.name}` });
                            });
                        }
                    } catch (e) {}
                }
            } else {
                addLog(`401 HATASI: Sunucu listesi çekilemedi. Token hatalı veya geçersiz.`);
            }
        } catch (err) {
            addLog(`Bağlantı Hatası: ${err.message}`);
        }
    }
    const uniqueTargets = Array.from(new Map(targets.map(item => [item.id, item])).values());
    addLog(`Yenileme tamamlandı: ${uniqueTargets.length} hedef listelendi.`);
    res.json(uniqueTargets);
});

// SIRALI VE SONSUZ DÖNGÜ MESAJ MOTORU
app.post('/api/start', (req, res) => {
    const { speed } = req.body;
    if (isRunning) return res.json({ status: 'already_running' });

    const data = loadData();
    if (!data.tokens || data.tokens.filter(t => t.trim()).length === 0 || !data.messages || data.messages.length === 0 || !data.selectedTarget) {
        addLog("HATA: Eksik veri var! Token, mesaj veya hedef kanal girilmemiş.");
        return res.json({ status: 'missing_data' });
    }

    isRunning = true;
    const delay = parseInt(speed) || 5000;
    addLog(`Sıralı sonsuz döngü başlatıldı (${delay}ms).`);

    botInterval = setInterval(async () => {
        if (!isRunning) return;
        const currentData = loadData();
        const cleanTokens = currentData.tokens.filter(t => t.trim());
        
        if (!cleanTokens.length || !currentData.messages.length || !currentData.selectedTarget) return;

        const randomToken = cleanTokens[Math.floor(Math.random() * cleanTokens.length)];
        
        let idx = currentData.currentIndex || 0;
        if (idx >= currentData.messages.length) {
            idx = 0;
        }

        let nextMessage = currentData.messages[idx];
        if (currentData.prefix) nextMessage = currentData.prefix + " " + nextMessage;

        let nextIdx = (idx + 1) % currentData.messages.length;
        
        saveData({ currentIndex: nextIdx });

        try {
            const headers = getDiscordHeaders(randomToken);

            await fetch(`https://discord.com/api/v9/channels/${currentData.selectedTarget}/typing`, {
                method: 'POST',
                headers: headers
            }).catch(() => {});

            setTimeout(async () => {
                if (!isRunning) return;
                const response = await fetch(`https://discord.com/api/v9/channels/${currentData.selectedTarget}/messages`, {
                    method: 'POST',
                    headers: headers,
                    body: JSON.stringify({ content: nextMessage, tts: false, flags: 0 })
                });

                if (response.ok) {
                    addLog(`BAŞARILI [Sıra: ${idx + 1}/${currentData.messages.length}]: Mesaj iletildi.`);
                } else {
                    const errDetails = await response.text();
                    addLog(`GÖNDERİM HATASI (${response.status}): ${errDetails}`);
                }
            }, 1000);

        } catch (e) {
            addLog(`Sistem Hatası: ${e.message}`);
        }

    }, delay);

    res.json({ status: 'started' });
});

app.post('/api/stop', (req, res) => {
    isRunning = false;
    clearInterval(botInterval);
    addLog("Sistem durduruldu.");
    res.json({ status: 'stopped' });
});

// WEB INTERFACE
app.get('/', (req, res) => {
    res.send(`
    <!DOCTYPE html>
    <html lang="tr">
    <head>
        <meta charset="UTF-8">
        <title>Discord Matrix Sender</title>
        <style>
            body { background-color: #0b0c10; color: #c5c6c7; font-family: sans-serif; margin: 0; padding: 20px; }
            .container { max-width: 1100px; margin: 0 auto; display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
            .card { background: #1f2833; border: 1px solid #45f3ff22; padding: 20px; border-radius: 8px; box-shadow: 0 4px 15px rgba(0,0,0,0.5); }
            h2 { color: #45f3ff; margin-top: 0; font-weight: 400; border-bottom: 1px solid #2f3e46; padding-bottom: 8px; }
            textarea { width: 100%; height: 150px; background: #0b0c10; border: 1px solid #45f3ff55; color: #fff; padding: 10px; border-radius: 4px; box-sizing: border-box; resize: vertical; }
            input[type="text"], input[type="number"] { width: 100%; background: #0b0c10; border: 1px solid #45f3ff55; color: #fff; padding: 10px; border-radius: 4px; box-sizing: border-box; margin-bottom: 10px; }
            .btn { background: #45f3ff; color: #0b0c10; border: none; padding: 10px 20px; font-weight: bold; cursor: pointer; border-radius: 4px; transition: 0.3s; }
            .btn:hover { background: #1f2833; color: #45f3ff; border: 1px solid #45f3ff; }
            .btn-danger { background: #ff4757; color: white; }
            .btn-danger:hover { background: #0b0c10; color: #ff4757; border: 1px solid #ff4757; }
            table { width: 100%; border-collapse: collapse; margin-top: 10px; background: #0b0c10; }
            th, td { border: 1px solid #2f3e46; padding: 10px; text-align: left; }
            th { background: #1f2833; color: #45f3ff; }
            tr.selected { background: #45f3ff22; border-left: 4px solid #45f3ff; color: #fff; }
            .status-bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; }
            .badge { padding: 5px 10px; border-radius: 4px; font-weight: bold; }
            .badge-success { background: #2ed573; color: #fff; }
            .badge-danger { background: #ff4757; color: #fff; }
            .log-box { width:100%; height:180px; background:#0b0c10; border:1px solid #ff475744; color:#ff4757; font-family:monospace; padding:10px; box-sizing:border-box; overflow-y:auto; border-radius:4px; font-size:13px; }
        </style>
    </head>
    <body>
    <div style="max-width: 1100px; margin: 0 auto;">
        <div class="card status-bar">
            <div>
                <span style="font-size: 20px; font-weight: bold; color: #45f3ff;">DISCORD REVOLUTION SENDER</span>
                <span style="margin-left: 20px;">Durum: <span id="statusBadge" class="badge badge-danger">DURDURULDU</span></span>
            </div>
            <div>
                <button class="btn" id="startBtn" onclick="startBot()">BAŞLAT</button>
                <button class="btn btn-danger" id="stopBtn" onclick="stopBot()">DURDUR</button>
            </div>
        </div>
    </div>
    <div class="container">
        <div class="card">
            <h2>Hız, Etiket & Manuel Giriş</h2>
            <label>Mesaj Atma Hızı (Milisaniye):</label>
            <input type="number" id="botSpeed" value="5000">
            <label>Prefix Etiketleyici:</label>
            <input type="text" id="botPrefix" placeholder="Örn: @everyone">
            <label>Manuel Hedef Kanal / Grup ID Gir:</label>
            <input type="text" id="manualTarget" placeholder="Kanal veya Grup ID" oninput="setManualTarget(this.value)">
        </div>
        <div class="card">
            <h2>Hedef Kanallar / Gruplar</h2>
            <button class="btn" onclick="fetchTargets()">Kanal ve Grupları Yenile</button>
            <div style="max-height: 200px; overflow-y: auto; margin-top:10px;">
                <table>
                    <thead>
                        <tr><th>Sunucu / Kanal Adı</th><th>Kanal ID</th></tr>
                    </thead>
                    <tbody id="targetTableBody">
                        <tr><td colspan="2" style="text-align:center;">Veri yok.</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
        <div class="card">
            <h2>Token Havuzu (Her satıra 1 Token)</h2>
            <textarea id="tokenArea" placeholder="Tokenleri alt alta yapıştırın..."></textarea>
            <button class="btn" style="margin-top:10px;" onclick="saveTokens()">Kaydet</button>
        </div>
        <div class="card">
            <h2>Mesaj Havuzu (Her satıra 1 Mesaj)</h2>
            <textarea id="messageArea" placeholder="Mesajları alt alta yazın..."></textarea>
            <button class="btn" style="margin-top:10px;" onclick="saveMessages()">Kaydet</button>
        </div>
    </div>
    
    <div style="max-width: 1100px; margin: 20px auto 0 auto;">
        <div class="card" style="border: 1px solid #ff475733;">
            <h2 style="color:#ff4757;">Canlı Hata & Durum Takip Konsolu</h2>
            <div class="log-box" id="logBox">Sistem bekleniyor...</div>
        </div>
    </div>

    <script>
        let selectedTargetId = "";
        async function init() {
            const res = await fetch('/api/data');
            const data = await res.json();
            document.getElementById('tokenArea').value = Array.isArray(data.tokens) ? data.tokens.join('\\n') : '';
            document.getElementById('messageArea').value = Array.isArray(data.messages) ? data.messages.join('\\n') : '';
            document.getElementById('botPrefix').value = data.prefix || '';
            if (data.selectedTarget) {
                selectedTargetId = data.selectedTarget;
                document.getElementById('manualTarget').value = data.selectedTarget;
            }
            checkStatus();
            setInterval(updateLogs, 2000);
        }
        async function updateLogs() {
            const res = await fetch('/api/logs');
            const data = await res.json();
            const logBox = document.getElementById('logBox');
            logBox.innerHTML = data.logs.length > 0 ? data.logs.join('<br>') : 'Aktif log yok...';
        }
        async function checkStatus() {
            const res = await fetch('/api/status');
            const data = await res.json();
            const badge = document.getElementById('statusBadge');
            if (data.isRunning) {
                badge.className = "badge badge-success";
                badge.innerText = "ÇALIŞIYOR (7/24)";
            } else {
                badge.className = "badge badge-danger";
                badge.innerText = "DURDURULDU";
            }
        }
        async function saveTokens() {
            const tokens = document.getElementById('tokenArea').value.split('\\n').map(t => t.trim()).filter(t => t !== '');
            await fetch('/api/save', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ tokens })
            });
            alert('Token havuzu başarıyla filtrelendi ve kaydedildi.');
        }
        async function saveMessages() {
            const messages = document.getElementById('messageArea').value.split('\\n').filter(m => m.trim() !== '');
            const prefix = document.getElementById('botPrefix').value;
            await fetch('/api/save', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ messages, prefix })
            });
            alert('Mesaj havuzu kaydedildi.');
        }
        async function setManualTarget(val) {
            selectedTargetId = val.trim();
            await fetch('/api/save', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ selectedTarget: selectedTargetId })
            });
        }
        async function fetchTargets() {
            const tbody = document.getElementById('targetTableBody');
            tbody.innerHTML = '<tr><td colspan="2" style="text-align:center;">Kanallar taranıyor...</td></tr>';
            const res = await fetch('/api/fetch-targets');
            const targets = await res.json();
            tbody.innerHTML = '';
            if(!targets || targets.length === 0) {
                tbody.innerHTML = '<tr><td colspan="2" style="text-align:center;">Kanal bulunamadı. Tokenleri kontrol edin.</td></tr>';
                return;
            }
            targets.forEach(t => {
                const tr = document.createElement('tr');
                if(t.id === selectedTargetId) tr.className = "selected";
                tr.onclick = async () => {
                    document.querySelectorAll('tr').forEach(r => r.classList.remove('selected'));
                    tr.className = "selected";
                    selectedTargetId = t.id;
                    document.getElementById('manualTarget').value = t.id;
                    await fetch('/api/save', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({ selectedTarget: selectedTargetId })
                    });
                };
                tr.innerHTML = "<td>" + t.name + "</td><td>" + t.id + "</td>";
                tbody.appendChild(tr);
            });
        }
        async function startBot() {
            const speed = document.getElementById('botSpeed').value;
            const prefix = document.getElementById('botPrefix').value;
            await fetch('/api/save', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ prefix, selectedTarget: selectedTargetId })
            });
            const res = await fetch('/api/start', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ speed })
            });
            const data = await res.json();
            if(data.status === 'missing_data') {
                alert('Başlatılamadı: Lütfen token, mesaj ve hedef kanal ID alanlarını doldurun.');
            }
            setTimeout(checkStatus, 500);
        }
        async function stopBot() {
            await fetch('/api/stop', { method: 'POST' });
            setTimeout(checkStatus, 500);
        }
        window.onload = init;
    </script>
    </body>
    </html>
    `);
});

app.get('*', (req, res) => res.redirect('/'));

app.listen(PORT, () => console.log(`Sistem ${PORT} portunda aktif.`));