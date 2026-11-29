/**
 * WONDER - Évaluation de formation
 * Fonction serverless Vercel : enregistre les réponses des participants dans Airtable.
 *
 * Le participant ne choisit plus sa session. Il saisit le nom de son entreprise,
 * et le rattachement à la bonne session se fait côté WONDER en croisant
 * l'entreprise et la date de réponse. Conséquence volontaire : cet endpoint
 * n'expose plus aucune liste de clients, un participant du Ritz ne peut plus
 * voir qu'il y a eu une session au Negresco.
 *
 * Variables d'environnement à définir dans Vercel (Settings > Environment Variables) :
 *   AIRTABLE_TOKEN    Personal Access Token Airtable, scopes data.records:read + data.records:write
 *   AIRTABLE_BASE_ID  appBs7YAeV2Ed3HxK   (base "WONDER Academy - Évaluations")
 *
 * Routes :
 *   GET   /api/evaluation   -> { ok: true }   test de déploiement, ne lit aucune donnée
 *   POST  /api/evaluation   -> { ok: true, id }
 *   PATCH /api/evaluation   -> { ok: true }   consentement de publication et mentions, recueillis
 *                                             sur l'écran final une fois la réponse enregistrée
 */

const BASE_ID = process.env.AIRTABLE_BASE_ID || 'appBs7YAeV2Ed3HxK';
const TOKEN   = process.env.AIRTABLE_TOKEN;
const T_EVAL  = 'Évaluations';
const API     = 'https://api.airtable.com/v0';

// Les 10 échelles autorisées, valeurs de 1 à 4.
// Toute autre clé envoyée par le navigateur est ignorée.
const ECHELLES = [
  '1. Le formateur maîtrise son sujet',
  '2. Il a rendu la journée vivante et utile',
  "3. J'ai pu poser mes questions et être entendu",
  '4. Les supports utilisés étaient clairs et appropriés',
  '5. Le contenu correspondait à la réalité de mon métier',
  '6. Les objectifs annoncés ont été atteints',
  "7. J'ai appris quelque chose que je ne savais pas faire avant",
  '8. Je vois ce que je vais changer dans ma pratique dès demain',
  "9. L'accueil et les conditions matérielles étaient à la hauteur",
  '10. Globalement, je suis satisfait de cette formation'
];

const BESOIN_OK = ['Oui', 'Non'];

// Les niveaux de consentement, repris mot pour mot des choix du champ Airtable.
// Toute autre valeur est refusée : on n'enregistre jamais un consentement approximatif.
// Les trois dernières viennent de l'ancien écran et restent acceptées pour une page
// encore en cache chez un participant.
const AUTORISATIONS = [
  'Non',
  'Oui, anonyme',
  'Oui, avec mentions',
  'Oui, sans mon nom',
  'Oui, avec mon nom',
  'Oui, avec mon nom et mon entreprise'
];

// Ce que le participant peut autoriser à citer avec son texte.
const MENTIONS = ['Nom', 'Poste', 'Entreprise'];

const F_CONSEIL = 'Conseil à un futur participant';

function airtable(chemin, options = {}) {
  return fetch(`${API}/${BASE_ID}/${chemin}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
}

function texte(v, max = 2000) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

// Lecture du corps de requête, avec repli si Vercel ne l'a pas déjà parsé.
function lireCorps(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch { return Promise.resolve({}); }
  }
  return new Promise(resolve => {
    let brut = '';
    req.on('data', c => { brut += c; if (brut.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(brut || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!TOKEN) return res.status(500).json({ error: 'AIRTABLE_TOKEN manquant' });

  /* ---------------- Test de déploiement ----------------
     Volontairement muet : il confirme que la fonction tourne et que le jeton
     est présent, sans jamais renvoyer de données de la base. */
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true });
  }

  /* ---------------- Enregistrement d'une réponse ---------------- */
  if (req.method === 'POST') {
    try {
      const body = await lireCorps(req);
      const fields = {};

      // Entreprise : seul champ exigé. C'est la clé de rattachement manuel à une session,
      // avec la date de réponse. Sans elle la réponse n'est rattachable à rien.
      const entreprise = texte(body.entreprise, 160);
      if (!entreprise) return res.status(400).json({ error: 'Entreprise manquante' });
      fields['Entreprise'] = entreprise;

      fields['Participant'] = texte(body.participant, 100) || 'Anonyme';

      const poste = texte(body.poste, 120);
      if (poste) fields['Poste'] = poste;

      // Échelles de 1 à 4
      const echelles = body.echelles || {};
      for (const nom of ECHELLES) {
        const v = Number(echelles[nom]);
        if (Number.isInteger(v) && v >= 1 && v <= 4) fields[nom] = v;
      }

      // Recommandation de 0 à 10. Le typeof est indispensable : sans réponse le navigateur
      // envoie null, et Number(null) vaut 0, ce qui enregistrerait un détracteur fantôme.
      if (typeof body.nps === 'number' && Number.isInteger(body.nps) && body.nps >= 0 && body.nps <= 10) {
        fields['Recommandation (0 à 10)'] = body.nps;
      }

      // Besoin spécifique
      if (BESOIN_OK.includes(body.besoin)) {
        fields['Difficulté liée à un besoin spécifique'] = body.besoin;
        if (body.besoin === 'Oui') {
          const p = texte(body.precision);
          if (p) fields['Précision sur le besoin spécifique'] = p;
        }
      }

      // Les deux champs libres. Le premier est posé tôt dans le parcours et peut devenir
      // public ; le second est le canal critique et reste toujours interne.
      const conseil = texte(body.conseil);
      if (conseil) fields[F_CONSEIL] = conseil;

      const ameliore = texte(body.ameliore);
      if (ameliore) fields['Ce qui pourrait être amélioré'] = ameliore;

      const r = await airtable(encodeURIComponent(T_EVAL), {
        method: 'POST',
        body: JSON.stringify({ records: [{ fields }], typecast: true })
      });
      if (!r.ok) throw new Error(await r.text());
      const j = await r.json();

      return res.status(200).json({ ok: true, id: j.records?.[0]?.id || null });
    } catch (err) {
      console.error('[evaluation] POST', err);
      return res.status(500).json({ error: 'Enregistrement impossible' });
    }
  }

  /* ---------------- Consentement de publication ----------------
     Appelé depuis l'écran final, une fois la réponse déjà enregistrée. Le participant
     a vu à ce moment le texte exact qui serait publié : c'est ce qui rend le
     consentement éclairé au sens du RGPD.
     Cinq champs modifiables et cinq seulement (autorisation, mentions, texte, nom, poste). Un identifiant d'enregistrement
     n'est pas un secret, donc cette route ne doit jamais pouvoir toucher aux notes,
     aux échelles ou au champ critique. */
  if (req.method === 'PATCH') {
    try {
      const body = await lireCorps(req);

      const id = texte(body.id, 20);
      if (!/^rec[A-Za-z0-9]{14}$/.test(id)) {
        return res.status(400).json({ error: 'Identifiant invalide' });
      }
      if (!AUTORISATIONS.includes(body.autorisation)) {
        return res.status(400).json({ error: 'Autorisation invalide' });
      }

      const fields = { 'Autorisation de publication': body.autorisation };

      // Les mentions n'ont de sens qu'avec « Oui, avec mentions ». Dans tous les autres cas
      // on vide le champ, pour qu'un participant qui décoche efface bien ses cases.
      const mentions = Array.isArray(body.mentions)
        ? [...new Set(body.mentions.filter(m => MENTIONS.includes(m)))]
        : [];
      if (body.autorisation === 'Oui, avec mentions' && !mentions.length) {
        return res.status(400).json({ error: 'Mentions manquantes' });
      }
      fields['Mentions autorisées'] = body.autorisation === 'Oui, avec mentions' ? mentions : [];

      // Texte éventuellement retouché par le participant avant de consentir.
      // C'est la version qu'il a validée qui doit être conservée.
      const conseil = texte(body.conseil);
      if (conseil) fields[F_CONSEIL] = conseil;

      // Nom saisi à ce moment, quand le participant choisit d'être cité
      // alors qu'il était resté anonyme au début du parcours.
      const participant = texte(body.participant, 100);
      if (participant) fields['Participant'] = participant;

      // Même logique pour le poste, quand il accepte qu'on le cite sans l'avoir donné.
      const poste = texte(body.poste, 120);
      if (poste) fields['Poste'] = poste;

      const r = await airtable(encodeURIComponent(T_EVAL), {
        method: 'PATCH',
        body: JSON.stringify({ records: [{ id, fields }], typecast: true })
      });
      if (!r.ok) throw new Error(await r.text());

      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error('[evaluation] PATCH', err);
      return res.status(500).json({ error: 'Enregistrement du consentement impossible' });
    }
  }

  res.setHeader('Allow', 'GET, POST, PATCH');
  return res.status(405).json({ error: 'Méthode non autorisée' });
};
