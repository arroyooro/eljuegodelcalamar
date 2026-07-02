const express = require('express');
const fs = require('fs').promises; 
const fsSincrono = require('fs');  
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.resolve(__dirname)));

const DATABASE_PATH = path.resolve(__dirname, 'database.json');
const CALENDARIO_PATH = path.resolve(__dirname, 'calendario_liga.json');
const REGLAS_PATH = path.join(__dirname, 'reglas.txt');
const COMUNICADO_PATH = path.join(__dirname, 'comunicado.txt');
const LOGS_PATH = path.join(__dirname, 'audit.log');

async function registrarLog(usuario, accion, detalles) {
    try {
        const ahora = new Date();
        const offsetEspaña = 2 * 60 * 60 * 1000; 
        const horaLocalEspaña = new Date(ahora.getTime() + offsetEspaña);
        
        const isoString = horaLocalEspaña.toISOString();
        const fechaFormateada = isoString.slice(0, 10);
        const horaFormateada = isoString.slice(11, 19);
        const timestampMadrid = `${fechaFormateada} ${horaFormateada}`;

        const lineaLog = `[${timestampMadrid}] Usuario: ${usuario} | Acción: ${accion} | Detalles: ${detalles}\n`;
        await fs.appendFile(LOGS_PATH, lineaLog, 'utf8');
    } catch (e) { console.error("Error escribiendo log:", e); }
}

app.get('/', (req, res) => { res.sendFile(path.join(__dirname, 'index.html')); });

async function leerJSON(ruta) { const contenido = await fs.readFile(ruta, 'utf8'); return JSON.parse(contenido); }
async function escribirJSON(ruta, datos) { await fs.writeFile(ruta, JSON.stringify(datos, null, 2), 'utf8'); }

app.post('/api/login', async (req, res) => {
    const { usuario, password } = req.body;
    try {
        const db = await leerJSON(DATABASE_PATH);
        if (!db || !db.jugadores) return res.status(500).json({ msg: "Error de estructura" });
        const user = db.jugadores[usuario];
        if (!user) return res.status(401).json({ msg: "Credenciales incorrectas" });
        if (user.password === password) { return res.json({ usuario: usuario, role: user.role || 'user' }); }
        res.status(401).json({ msg: "Credenciales incorrectas" });
    } catch (error) { res.status(500).send("Error"); }
});

app.get('/api/data', async (req, res) => {
    try {
        const db = await leerJSON(DATABASE_PATH);
        const calendarioData = await leerJSON(CALENDARIO_PATH);
        const jActual = db.configuracion.jornada_actual;
        const jClave = `jornada_${jActual}`;
        let votosPublicos = db.configuracion.jornada_comenzada;
        
        if (calendarioData.jornadas && calendarioData.jornadas[jClave] && calendarioData.jornadas[jClave].fecha_limite) {
            let fechaLimStr = calendarioData.jornadas[jClave].fecha_limite;
            if (!fechaLimStr.includes('Z') && !fechaLimStr.includes('+')) { fechaLimStr += "+02:00"; }
            if (Date.now() >= new Date(fechaLimStr).getTime()) { votosPublicos = true; }
        }
        let txtComunicado = ""; try { txtComunicado = await fs.readFile(COMUNICADO_PATH, 'utf8'); } catch(e) {}
        res.json({ configuracion: db.configuracion, jugadores: db.jugadores, calendario: calendarioData.jornadas, votos_publicos_calculados: votosPublicos, comunicado: txtComunicado });
    } catch (error) { res.status(500).send("Error"); }
});

app.post('/api/votar', async (req, res) => {
    const { jugador, voto } = req.body;
    try {
        const db = await leerJSON(DATABASE_PATH);
        const calendarioData = await leerJSON(CALENDARIO_PATH);
        const jClave = `jornada_${db.configuracion.jornada_actual}`;
        
        if (calendarioData.jornadas && calendarioData.jornadas[jClave] && calendarioData.jornadas[jClave].fecha_limite) {
            let fechaLimStr = calendarioData.jornadas[jClave].fecha_limite;
            if (!fechaLimStr.includes('Z') && !fechaLimStr.includes('+')) { fechaLimStr += "+02:00"; }
            if (Date.now() >= new Date(fechaLimStr).getTime()) { return res.status(403).json({ msg: "🔒 ERROR CRÍTICO: El plazo de envío ha expirado automáticamente." }); }
        }
        const user = db.jugadores[jugador];
        if (!user) return res.status(404).send("No encontrado");
        
        if (voto.equipoQuemado && user.equipos_usados && user.equipos_usados.includes(voto.equipoQuemado)) { return res.status(403).json({ msg: "El equipo TITULAR ya fue consumido anteriormente." }); }
        if (voto.reserva && voto.reserva.equipoQuemado && user.equipos_usados && user.equipos_usados.includes(voto.reserva.equipoQuemado)) { return res.status(403).json({ msg: "El equipo RESERVA ya fue consumido anteriormente." }); }

        voto.hora_voto = new Date().toISOString();
        user.voto_jornada = voto;
        await escribirJSON(DATABASE_PATH, db);
        res.json({ success: true });
    } catch (error) { res.status(500).send("Error"); }
});

app.post('/api/admin/comunicado-guardar', async (req, res) => { const { texto } = req.body; try { await fs.writeFile(COMUNICADO_PATH, texto || "", 'utf8'); res.json({ success: true }); } catch (e) { res.status(500).send("Error escribiendo comunicado"); } });
app.post('/api/admin/reglas-guardar', async (req, res) => { const { texto, operador } = req.body; try { await fs.writeFile(REGLAS_PATH, texto || "", 'utf8'); await registrarLog(operador || 'ADMIN', 'ACTUALIZAR_REGLAS', 'Sobreescrito el fichero reglas.txt desde el panel.'); res.sendStatus(200); } catch (e) { res.status(500).send("Error al escribir el archivo de reglas"); } });

app.post('/api/admin/establecer-fechas', async (req, res) => {
    const { numJornada, fechaLimite, fechaInicio } = req.body;
    try {
        const cal = await leerJSON(CALENDARIO_PATH);
        if (!cal.jornadas[`jornada_${numJornada}`]) { cal.jornadas[`jornada_${numJornada}`] = { partidos: [], fecha_limite: "", fecha_inicio: "" }; }
        cal.jornadas[`jornada_${numJornada}`].fecha_limite = fechaLimite;
        cal.jornadas[`jornada_${numJornada}`].fecha_inicio = fechaInicio;
        await escribirJSON(CALENDARIO_PATH, cal);
        res.sendStatus(200);
    } catch (error) { res.status(500).send("Error de guardado de calendario."); }
});

app.post('/api/admin/ajusticiar-jornada', async (req, res) => {
    const { resultados } = req.body;
    try {
        const db = await leerJSON(DATABASE_PATH);
        const conf = db.configuracion;
        const jAct = conf.jornada_actual;
        const claveJor = `jornada_${jAct}`;
        let eliminadosPorIncomparecencia = 0;

        Object.keys(db.jugadores).forEach(nombre => {
            const user = db.jugadores[nombre];
            if (user.estado !== 'vivo') return;
            const v = user.voto_jornada;
            if (!user.historico) user.historico = {};
            if (!user.equipos_usados) user.equipos_usados = [];

            if (!v) { user.estado = 'eliminado'; user.historico[claveJor] = { partidoId: null, voto: null, equipoQuemado: "No presentado", resultado: "fallo" }; eliminadosPorIncomparecencia++; return; }

            const resultadoTitular = resultados[v.partidoId.toString()];
            if (resultadoTitular === 'S' && v.reserva) {
                const resultadoReserva = resultados[v.reserva.partidoId.toString()];
                if (resultadoReserva === 'S') {
                    user.historico[claveJor] = { partidoId: v.partidoId, voto: null, equipoQuemado: "Doble Suspensión", resultado: "vivo" };
                } else if (v.reserva.voto === resultadoReserva) {
                    if (!user.equipos_usados.includes(v.reserva.equipoQuemado)) user.equipos_usados.push(v.reserva.equipoQuemado);
                    user.historico[claveJor] = { partidoId: v.reserva.partidoId, voto: v.reserva.voto, equipoQuemado: `${v.reserva.equipoQuemado} (Reserva)`, resultado: "vivo" };
                } else {
                    user.estado = 'eliminado'; user.historico[claveJor] = { partidoId: v.reserva.partidoId, voto: v.reserva.voto, equipoQuemado: `${v.reserva.equipoQuemado} (Reserva)`, resultado: "fallo" };
                }
            } else {
                if (v.equipoQuemado && !user.equipos_usados.includes(v.equipoQuemado)) { user.equipos_usados.push(v.equipoQuemado); }
                if (v.voto === resultadoTitular) {
                    user.historico[claveJor] = { partidoId: v.partidoId, voto: v.voto, equipoQuemado: v.equipoQuemado, resultado: "vivo" };
                } else {
                    user.estado = 'eliminado'; user.historico[claveJor] = { partidoId: v.partidoId, voto: v.voto, equipoQuemado: v.equipoQuemado, resultado: "fallo" };
                }
            }
        });

        Object.keys(db.jugadores).forEach(nombre => { db.jugadores[nombre].voto_jornada = null; });
        conf.jornada_actual = jAct + 1; conf.jornada_comenzada = false;
        await escribirJSON(DATABASE_PATH, db);
        await registrarLog('SISTEMA', 'AJUSTICIAMIENTO', `Fase J${jAct} resuelta. Incomparecencias letales: ${eliminadosPorIncomparecencia}. Avanzado a J${conf.jornada_actual}.`);
        res.json({ success: true, nuevaJornada: conf.jornada_actual });
    } catch (error) { res.status(500).send("Error"); }
});

app.post('/api/usuarios/crear', async (req, res) => { const { operador, username, password, role } = req.body; try { const db = await leerJSON(DATABASE_PATH); if (db.jugadores && db.jugadores[username]) return res.status(400).json({ msg: "Ya existe." }); db.jugadores[username] = { password, role: role || "user", estado: "vivo", equipos_usados: [], voto_jornada: null, historico: {} }; await escribirJSON(DATABASE_PATH, db); await registrarLog(operador, 'ALTA_USUARIO', `Registrado: ${username} como ${role}`); res.json({ success: true }); } catch (e) { res.status(500).send("Error"); } });
app.post('/api/usuarios/actualizar-masivo', async (req, res) => { const { operador, modificaciones } = req.body; try { const db = await leerJSON(DATABASE_PATH); Object.keys(modificaciones).forEach(username => { if (db.jugadores && db.jugadores[username]) { const mod = modificaciones[username]; db.jugadores[username].role = mod.nuevoRol; db.jugadores[username].estado = mod.nuevoEstado; db.jugadores[username].equipos_usados = mod.nuevosEquipos ? mod.nuevosEquipos.split(',').map(e => e.trim()).filter(e => e !== "") : []; } }); await escribirJSON(DATABASE_PATH, db); await registrarLog(operador, 'MODIFICACION_MASIVA', `Consolidados cambios de censo general.`); res.json({ success: true }); } catch (e) { res.status(500).send("Error"); } });
app.post('/api/admin/forzar-voto-manual', async (req, res) => { const { operador, username, jornada, partidoId, signo, reserva } = req.body; try { const db = await leerJSON(DATABASE_PATH); const cal = await leerJSON(CALENDARIO_PATH); if (!db.jugadores[username]) return res.status(404).send("No existe el usuario"); const claveJor = `jornada_${jornada}`; const partido = cal.jornadas[claveJor]?.partidos?.find(p => p.id === parseInt(partidoId)); if (!partido) return res.status(404).send("No existe el enfrentamiento"); const equipoQuemado = signo === '1' ? partido.local : partido.visitante; const objetoVoto = { partidoId: parseInt(partidoId), voto: signo, equipoQuemado, reserva: reserva || null, jornada: parseInt(jornada), hora_voto: new Date().toISOString() + " (Forzado)" }; if (parseInt(jornada) === db.configuracion.jornada_actual) { db.jugadores[username].voto_jornada = objetoVoto; } else { if (!db.jugadores[username].historico) db.jugadores[username].historico = {}; db.jugadores[username].historico[claveJor] = { partidoId: parseInt(partidoId), voto: signo, equipoQuemado, resultado: "vivo" }; } if (!db.jugadores[username].equipos_usados) db.jugadores[username].equipos_usados = []; if (!db.jugadores[username].equipos_usados.includes(equipoQuemado)) db.jugadores[username].equipos_usados.push(equipoQuemado); await escribirJSON(DATABASE_PATH, db); await registrarLog(operador, 'FORZAR_VOTO_MANUAL', `Inyectado voto manual a ${username} en J${jornada}`); res.json({ success: true }); } catch (e) { res.status(500).send("Error"); } });
app.post('/api/usuarios/eliminar', async (req, res) => { const { operador, username } = req.body; try { const db = await leerJSON(DATABASE_PATH); if (db.jugadores && db.jugadores[username]) { delete db.jugadores[username]; await escribirJSON(DATABASE_PATH, db); await registrarLog(operador, 'ELIMINAR_USUARIO', username); return res.json({ success: true }); } res.status(404).send("No encontrado"); } catch (e) { res.status(500).send("Error"); } });

app.get('/api/admin/calendario-completo', async (req, res) => { try { res.json(await leerJSON(CALENDARIO_PATH)); } catch (e) { res.status(500).end(); } });
app.get('/api/logs', async (req, res) => { try { if (!fsSincrono.existsSync(LOGS_PATH)) return res.json({ logs: [] }); res.json({ logs: (await fs.readFile(LOGS_PATH, 'utf8')).trim().split('\n').reverse() }); } catch (e) { res.status(500).send("Error"); } });
app.post('/api/usuario/actualizar-perfil', async (req, res) => { const { jugador, password } = req.body; try { const db = await leerJSON(DATABASE_PATH); const u = db.jugadores[jugador]; u.password = password; await escribirJSON(DATABASE_PATH, db); res.sendStatus(200); } catch (e) { res.status(500).send("Error"); } });
app.get('/api/reglas', async (req, res) => { try { if(!fsSincrono.existsSync(REGLAS_PATH)) { await fs.writeFile(REGLAS_PATH, "Reglamento no redactado aún.", "utf8"); } res.json({ reglas: await fs.readFile(REGLAS_PATH, 'utf8') }); } catch(e) { res.status(500).send("Error"); } });
app.post('/api/toggle-jornada', async (req, res) => { const { comenzada } = req.body; try { const db = await leerJSON(DATABASE_PATH); db.configuracion.jornada_comenzada = comenzada; await escribirJSON(DATABASE_PATH, db); res.sendStatus(200); } catch (e) { res.status(500).send("Error"); } });
app.post('/api/admin/cambiar-jornada-activa', async (req, res) => { const { nuevaJornada } = req.body; try { const db = await leerJSON(DATABASE_PATH); db.configuracion.jornada_actual = parseInt(nuevaJornada); db.configuracion.jornada_comenzada = false; await escribirJSON(DATABASE_PATH, db); res.json({ success: true, jornada_actual: db.configuracion.jornada_actual }); } catch (error) { res.status(500).send("Error"); } });
app.post('/api/admin/resucitar-todos', async (req, res) => { try { const db = await leerJSON(DATABASE_PATH); Object.keys(db.jugadores).forEach(n => { db.jugadores[n].estado = "vivo"; db.jugadores[n].equipos_usados = []; db.jugadores[n].voto_jornada = null; db.jugadores[n].historico = {}; }); db.configuracion.jornada_comenzada = false; await escribirJSON(DATABASE_PATH, db); res.sendStatus(200); } catch (error) { res.status(500).send("Error"); } });
app.post('/api/reset-equipos', async (req, res) => { try { const db = await leerJSON(DATABASE_PATH); Object.keys(db.jugadores).forEach(j => { db.jugadores[j].equipos_usados = []; db.jugadores[j].voto_jornada = null; db.jugadores[j].historico = {}; db.jugadores[j].estado = "vivo"; }); db.configuracion.jornada_comenzada = false; await escribirJSON(DATABASE_PATH, db); res.sendStatus(200); } catch (error) { res.status(500).send("Error"); } });
app.post('/api/admin/cargar-calendario-csv', async (req, res) => { const { jornadasProcesadas, operador } = req.body; try { const cal = await leerJSON(CALENDARIO_PATH); Object.keys(jornadasProcesadas).forEach(k => { cal.jornadas[k] = jornadasProcesadas[k]; }); await escribirJSON(CALENDARIO_PATH, cal); res.sendStatus(200); } catch (e) { res.status(500).send("Error"); } });

app.post('/api/admin/guardar-partidos', async (req, res) => {
    const { numJornada, partidos } = req.body;
    try { 
        const cal = await leerJSON(CALENDARIO_PATH); 
        if (!cal.jornadas[`jornada_${numJornada}`]) { cal.jornadas[`jornada_${numJornada}`] = { partidos: [], fecha_limite: "", fecha_inicio: "" }; }
        cal.jornadas[`jornada_${numJornada}`].partidos = partidos; 
        await escribirJSON(CALENDARIO_PATH, cal); 
        res.sendStatus(200); 
    } catch (error) { res.status(500).send("Error"); }
});

app.listen(PORT, () => console.log(`Servidor unificado, elástico y responsive en puerto ${PORT}`));