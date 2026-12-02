/**
 * WONDER - Exemple de rapport X-Ray
 * Fonction serverless Vercel : enregistre chaque demande de l'exemple de rapport
 * dans le CRM Airtable, table « 📄 Demandes rapport X-Ray ».
 *
 * La page télécharge le PDF quoi qu'il arrive : un échec d'enregistrement ne doit
 * jamais priver un visiteur du rapport. Les erreurs sont visibles dans les logs Vercel.
 *
 * Variables d'environnement à définir dans Vercel (Settings > Environment Variables) :
 *   AIRTABLE_TOKEN        le même jeton que pour /api/evaluation. Il doit avoir accès à la base
 *                         « CRM Prospects & Partenariats » (scope data.records:write).
 *   AIRTABLE_CRM_BASE_ID  appWivhsIbPSIQmSz   (facultatif, valeur par défaut ci-dessous)
 *
 * Routes :
 *   GET  /api/xray-specimen  -> { ok: true }   test de déploiement, ne lit aucune donnée
 *   POST /api/xray-specimen  -> { ok: true }
 */

const BASE_ID = process.env.AIRTABLE_CRM_BASE_ID || 'appWivhsIbPSIQmSz';
const TABLE   = 'tblWXzB34RLtCxH8t'; // 📄 Demandes rapport X-Ray
const TOKEN   = process.env.AIRTABLE_TOKEN;
const API     = 'https://api.airtable.com/v0';

// Les quatre boutons de la page, repris mot pour mot des choix du champ Airtable.
const BOUTONS = ['Hero', 'Ce que vous recevez', 'CTA final', 'Barre mobile'];

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function texte(v, max = 160) {
  return typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '';
}

// Lecture du corps de requête, avec repli si Vercel ne l'a pas déjà parsé.
function lireCorps(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch { return Promise.resolve({}); }
  }
  return new Promise(resolve => {
    let brut = '';
    req.on('data', c => { brut += c; if (brut.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(brut || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!TOKEN) return res.status(500).json({ error: 'AIRTABLE_TOKEN manquant' });

  if (req.method === 'GET') {
    return res.status(200).json({ ok: true });
  }

  if (req.method === 'POST') {
    try {
      const body = await lireCorps(req);

      // Champ piège invisible : un robot le remplit, un humain jamais.
      // On répond « ok » sans rien enregistrer, pour ne pas le renseigner.
      if (texte(body.site)) return res.status(200).json({ ok: true });

      const prenom        = texte(body.prenom, 80);
      const nom           = texte(body.nom, 80);
      const email         = texte(body.email, 160).toLowerCase();
      const etablissement = texte(body.etablissement, 160);

      if (!prenom || !nom || !etablissement || !EMAIL_OK.test(email)) {
        return res.status(400).json({ error: 'Champs manquants ou e-mail invalide' });
      }
      // Pas de consentement, pas d'enregistrement.
      if (body.rgpd !== true) {
        return res.status(400).json({ error: 'Consentement manquant' });
      }

      const fields = {
        'Nom complet': `${prenom} ${nom}`,
        'Prénom': prenom,
        'Nom': nom,
        'Email': email,
        'Établissement': etablissement,
        'Consentement RGPD': true
      };
      if (BOUTONS.includes(body.bouton)) fields['Bouton'] = body.bouton;

      const r = await fetch(`${API}/${BASE_ID}/${TABLE}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: [{ fields }] })
      });
      if (!r.ok) throw new Error(await r.text());

      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error('[xray-specimen] POST', err);
      return res.status(500).json({ error: 'Enregistrement impossible' });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'Méthode non autorisée' });
};
