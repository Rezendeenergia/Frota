import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { criarRouter as criarRastreamento, rotasCustos } from './lib/rastreamento.js';
import { criarRouterFrota } from './lib/frota.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const PORT = process.env.PORT || 3000;

const app = express();
// Render fica atrás de proxy: necessário para IP real (limite de login) e cookie Secure.
app.set('trust proxy', 1);

// Central da Frota: login Microsoft + dados de veículos/abastecimento.
app.use('/api/frota', criarRouterFrota());

// Histórico do rastreamento (login próprio; acessa o Supabase só daqui).
app.use('/api/rast', criarRastreamento());

// Controle de custos da frota (mesma autenticação do rastreamento).
rotasCustos(app);

app.use(express.static(PUBLIC_DIR));

// Central da Frota — tela principal e tela de login.
app.get('/frota', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'frota.html')));
app.get('/frota/login', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'frota-login.html')));

// Análises do rastreamento (fora de horário + motor ligado parado), com histórico.
app.get('/rastreamento', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'rastreamento.html'));
});
app.get(['/fora-horario', '/fora-horario.html'], (req, res) => res.redirect(302, '/rastreamento'));

// O painel de TV foi retirado: o endereço raiz e qualquer outro endereço
// desconhecido levam para a Central da Frota.
app.get(/^(?!\/api\/).*/, (req, res) => res.redirect(302, '/frota'));

app.listen(PORT, () => {
  console.log(`Central da Frota rodando na porta ${PORT}`);
});
