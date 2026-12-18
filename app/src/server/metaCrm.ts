/**
 * Retour des étapes de prospect vers Meta (Conversions API pour CRM).
 *
 * Chaque fois qu'un prospect venu d'un formulaire instantané Meta change de
 * statut dans Gestia, on l'annonce à Meta. C'est ce qui permet à l'objectif
 * « Prospects de conversion » d'optimiser la diffusion vers les personnes qui
 * deviennent réellement « qualifié » ou « converti », et non vers celles qui
 * remplissent simplement le formulaire.
 *
 * Un prospect Meta se reconnaît à son `externalId` : l'export de Meta l'écrit
 * `l:<chiffres>`, et c'est cette valeur que la clé anti-doublon du webhook
 * enregistre. Tout autre prospect (Google Maps, saisie manuelle, autre source)
 * est ignoré sans bruit.
 *
 * Configuration (variables d'environnement serveur) :
 *   META_CRM_DATASET_ID     identifiant du jeu de données CRM (Events Manager)
 *   META_CRM_ACCESS_TOKEN   jeton d'accès de ce jeu de données
 *   META_CRM_COMPANY_ID     facultatif — limite l'envoi à une seule entreprise
 *   META_GRAPH_API_VERSION  facultatif — version de l'API Graph
 *
 * Sans identifiant ni jeton, rien n'est envoyé : la fonction est inerte.
 *
 * Jamais bloquant : un déplacement de carte ne doit pas échouer, ni même
 * ralentir, parce que Meta est lent ou refuse un événement. L'envoi part en
 * arrière-plan et ses erreurs finissent dans le journal.
 */

const DEFAULT_GRAPH_VERSION = 'v24.0';
const TIMEOUT_MS = 8000;
const META_LEAD_ID = /^l:(\d{5,20})$/;

/** L'identifiant Meta d'un prospect, ou null s'il ne vient pas d'un formulaire Meta. */
export function metaLeadId(externalId: string | null | undefined): string | null {
  const match = META_LEAD_ID.exec(String(externalId ?? '').trim());
  return match ? match[1] : null;
}

type StageArgs = {
  companyId: string;
  externalId: string | null | undefined;
  /** La clé du statut Gestia (nouveau, qualifie, converti…) : elle devient le nom de l'étape chez Meta. */
  status: string;
};

/**
 * Annonce une étape à Meta, en arrière-plan. Ne lève jamais et ne s'attend pas.
 */
export function sendLeadStage(args: StageArgs): void {
  void deliver(args).catch(err => {
    console.error('[metaCrm] envoi de l’étape impossible', err);
  });
}

async function deliver({ companyId, externalId, status }: StageArgs): Promise<void> {
  const datasetId = (process.env.META_CRM_DATASET_ID || '').trim();
  const token = (process.env.META_CRM_ACCESS_TOKEN || '').trim();
  if (!datasetId || !token) return;

  const onlyCompany = (process.env.META_CRM_COMPANY_ID || '').trim();
  if (onlyCompany && onlyCompany !== companyId) return;

  const leadId = metaLeadId(externalId);
  const stage = String(status || '').trim();
  if (!leadId || !stage) return;

  const version = (process.env.META_GRAPH_API_VERSION || '').trim() || DEFAULT_GRAPH_VERSION;

  // `lead_id` doit partir comme un nombre, mais il peut dépasser ce qu'un
  // nombre JavaScript représente exactement : on sérialise avec un repère,
  // puis on y écrit les chiffres tels quels.
  const body = JSON.stringify({
    data: [
      {
        event_name: stage,
        event_time: Math.floor(Date.now() / 1000),
        action_source: 'system_generated',
        custom_data: { event_source: 'crm', lead_event_source: 'Gestia' },
        user_data: { lead_id: '__LEAD_ID__' },
      },
    ],
  }).replace('"__LEAD_ID__"', leadId);

  const res = await fetch(
    `https://graph.facebook.com/${version}/${encodeURIComponent(datasetId)}/events`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error(`[metaCrm] Meta a refusé l’étape « ${stage} » (${res.status}) : ${text.slice(0, 500)}`);
  }
}
