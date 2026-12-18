import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { criarRouterFrota } from './lib/frota.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const PORT = process.env.PORT || 3000;

const app = express();
// Render fica atrás de proxy: necessário para IP real (limite de login) e cookie Secure.
app.set('trust proxy', 1);

// Central da Frota: login Microsoft + dados de veículos/abastecimento.
app.use('/api/frota', criarRouterFrota());

app.use(express.static(PUBLIC_DIR));

// Central da Frota — tela principal e tela de login.
app.get('/frota', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'frota.html')));
// Checagem diária pelo QR code da máquina (sem login; o código da máquina vai no endereço).
app.get('/checagem/:token', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'checagem.html')));
app.get('/frota/login', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'frota-login.html')));

// O painel de TV e o rastreamento (/rastreamento) foram retirados: o endereço
// raiz e qualquer outro endereço desconhecido levam para a Central da Frota.
app.get(/^(?!\/api\/).*/, (req, res) => res.redirect(302, '/frota'));

app.listen(PORT, () => {
  console.log(`Central da Frota rodando na porta ${PORT}`);
});
