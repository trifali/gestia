/**
 * Retour des étapes de prospect vers Meta (Conversions API pour CRM).
 *
 * Quand un prospect venu d'un formulaire instantané Meta arrive, puis quand sa
 * carte atteint la colonne « bon prospect » ou « client » du tableau, on
 * l'annonce à Meta. Les autres déplacements ne sont pas envoyés. C'est ce qui permet à l'objectif
 * « Prospects de conversion » d'optimiser la diffusion vers les personnes qui
 * deviennent réellement « qualifié » ou « converti », et non vers celles qui
 * remplissent simplement le formulaire.
 *
 * Réglé par tableau, pas par serveur : le jeu de données et son jeton vivent
 * sur la source du tableau (`LeadInboundWebhook.metaDatasetId` et
 * `metaAccessToken`), saisis dans le panneau « Connexion ». Deux tableaux
 * peuvent ainsi alimenter deux comptes publicitaires différents, et un tableau
 * sans réglage n'envoie rien.
 *
 * Un prospect Meta se reconnaît à son `externalId` : l'export de Meta l'écrit
 * `l:<chiffres>`, et c'est cette valeur que la clé anti-doublon du webhook
 * enregistre. Tout autre prospect (Google Maps, saisie manuelle, autre source)
 * est ignoré sans bruit.
 *
 * Jamais bloquant : un déplacement de carte ne doit pas échouer, ni même
 * ralentir, parce que Meta est lent ou refuse un événement. L'envoi part en
 * arrière-plan et ses erreurs finissent dans le journal.
 */

import { prisma } from 'wasp/server';

const DEFAULT_GRAPH_VERSION = 'v24.0';
const TIMEOUT_MS = 8000;
const META_LEAD_ID = /^l:(\d{5,20})$/;

/** L'identifiant Meta d'un prospect, ou null s'il ne vient pas d'un formulaire Meta. */
export function metaLeadId(externalId: string | null | undefined): string | null {
  const match = META_LEAD_ID.exec(String(externalId ?? '').trim());
  return match ? match[1] : null;
}

type StageArgs = {
  /** Le tableau du prospect : c'est sa source qui porte le réglage Meta. */
  searchId: string;
  externalId: string | null | undefined;
  /** La clé du statut Gestia (nouveau, qualifie, converti…) : elle devient le nom de l'étape chez Meta. */
  status: string;
  /** La colonne que la carte quitte. Absente à l'arrivée du prospect. */
  previousStatus?: string | null;
  /** Vrai pour l'envoi fait à la création de la carte : l'étape « nouveau prospect ». */
  arrival?: boolean;
};

/**
 * Annonce une étape à Meta, en arrière-plan. Ne lève jamais et ne s'attend pas.
 */
export function sendLeadStage(args: StageArgs): void {
  void deliver(args).catch(err => {
    console.error('[metaCrm] envoi de l’étape impossible', err);
  });
}

/** Ce qu'un déplacement de carte a donné chez Meta. Absent quand rien n'est parti. */
export type MetaSendResult = {
  status: 'accepted' | 'refused';
  /** L'étape annoncée : bon prospect, ou client. */
  stage: 'qualified' | 'converted';
  /** La raison donnée par Meta, quand il refuse. */
  error?: string;
};

/**
 * Annonce le déplacement d'une carte à Meta et **attend la réponse**, pour que
 * l'écran puisse dire « envoyé à Meta » seulement quand c'est vrai — et jamais
 * pour un prospect saisi à la main ou une colonne que Meta ne suit pas.
 *
 * Rend `null` quand rien n'avait à partir. Ne lève jamais : un déplacement de
 * carte ne doit pas échouer à cause de Meta. L'attente est bornée par le délai
 * de l'appel, et ne concerne que les prospects Meta déposés dans une colonne
 * suivie — tous les autres déplacements reviennent sans avoir rien attendu.
 */
export async function reportLeadMove(args: StageArgs): Promise<MetaSendResult | null> {
  try {
    const error = await deliver(args);
    if (error === undefined) return null;
    const source = await (prisma as any).leadInboundWebhook.findUnique({
      where: { searchId: args.searchId },
      select: { metaConvertedStatus: true },
    });
    const stage = args.status === source?.metaConvertedStatus ? 'converted' : 'qualified';
    return error === null ? { status: 'accepted', stage } : { status: 'refused', stage, error };
  } catch (err) {
    console.error('[metaCrm] envoi de l’étape impossible', err);
    return null;
  }
}

/**
 * Envoie, et rend ce qu'il s'est passé : `undefined` si rien n'avait à partir,
 * `null` si Meta a accepté, sinon la raison du refus.
 */
async function deliver({ searchId, externalId, status, previousStatus, arrival }: StageArgs): Promise<string | null | undefined> {
  // Le filtre le moins cher d'abord : la plupart des prospects ne viennent pas
  // de Meta, et n'ont pas à coûter une requête.
  const leadId = metaLeadId(externalId);
  const stage = String(status || '').trim();
  if (!leadId || !stage || !searchId) return;

  const source = await (prisma as any).leadInboundWebhook.findUnique({
    where: { searchId },
    select: { metaDatasetId: true, metaAccessToken: true, metaQualifiedStatus: true, metaConvertedStatus: true },
  });
  const datasetId = (source?.metaDatasetId || '').trim();
  const token = (source?.metaAccessToken || '').trim();
  if (!datasetId || !token) return;

  const version = (process.env.META_GRAPH_API_VERSION || '').trim() || DEFAULT_GRAPH_VERSION;

  // `lead_id` doit partir comme un nombre, mais il peut dépasser ce qu'un
  // nombre JavaScript représente exactement : on sérialise avec un repère,
  // puis on y écrit les chiffres tels quels.
  const now = Math.floor(Date.now() / 1000);
  const event = (name: string, time: number) => ({
    event_name: name,
    event_time: time,
    action_source: 'system_generated',
    custom_data: { event_source: 'crm', lead_event_source: 'Gestia' },
    user_data: { lead_id: '__LEAD_ID__' },
  });

  // Meta veut les étapes dans l'ordre : un prospect « converti » doit avoir été
  // « qualifié » avant. Une vente conclue au premier appel saute cette colonne —
  // on annonce alors l'étape manquante une seconde plus tôt, plutôt que de
  // demander à quelqu'un de déplacer la carte deux fois. Renvoyer « qualifié »
  // pour un prospect qui l'avait déjà été est sans effet : Meta compte des
  // prospects uniques par étape.
  const qualified = (source?.metaQualifiedStatus || '').trim();
  const converted = (source?.metaConvertedStatus || '').trim();

  // Seules trois étapes partent chez Meta : l'arrivée, « bon prospect » et
  // « client ». Meta n'apprend que du positif — lui annoncer « rappel » ou
  // « poubelle » ne lui sert à rien et encombre l'entonnoir à configurer dans
  // Events Manager. Tant qu'aucune colonne n'est désignée, seule l'arrivée part.
  if (!arrival && stage !== qualified && stage !== converted) return;

  const events = [event(stage, now)];
  if (converted && qualified && stage === converted && qualified !== converted && previousStatus !== qualified) {
    events.unshift(event(qualified, now - 1));
  }

  const body = JSON.stringify({ data: events }).split('"__LEAD_ID__"').join(leadId);

  // Le résultat s'écrit sur la source du tableau : c'est ce que le panneau
  // « Retour des statuts vers Meta » affiche, pour qu'un refus se voie sans
  // ouvrir le journal du serveur.
  let error: string | null = null;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${version}/${encodeURIComponent(datasetId)}/events`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!res.ok) error = await describeMetaError(res);
  } catch (err: any) {
    error = `Meta injoignable : ${err?.message ?? 'erreur réseau'}`;
  }

  if (error) console.error(`[metaCrm] Meta a refusé l’étape « ${stage} » : ${error}`);
  await (prisma as any).leadInboundWebhook
    .update({ where: { searchId }, data: { metaLastSentAt: new Date(), metaLastError: error } })
    .catch(() => undefined);
  return error;
}

/**
 * Le test de connexion : un vrai envoi, attendu, dont on rend la réponse.
 *
 * Un jeton de l'API Conversions ne sait qu'envoyer — lui faire *lire* le jeu de
 * données échoue toujours (« Missing Permission »), même quand tout marche. On
 * teste donc ce qui compte : on renvoie l'arrivée d'un prospect Meta déjà sur
 * le tableau. C'est un fait vrai, déjà annoncé une fois, et Meta compte des
 * prospects uniques par étape : le test ne fausse aucun chiffre, et il emprunte
 * exactement le chemin d'un envoi réel — jeton, jeu de données, version, format.
 */
export async function testMetaConnection(args: {
  searchId: string;
  externalId: string;
  arrivalStatus: string;
}): Promise<{ ok: boolean; message: string }> {
  const result = await deliver({
    searchId: args.searchId,
    externalId: args.externalId,
    status: args.arrivalStatus,
    arrival: true,
  }).catch((err: any) => `Envoi impossible : ${err?.message ?? 'erreur inconnue'}`);
  if (result === undefined) return { ok: false, message: "Enregistrez d'abord l'identifiant et le jeton." };
  if (result === null) return { ok: true, message: 'Meta a accepté l\'envoi de test. La connexion fonctionne.' };
  return { ok: false, message: `Meta a refusé l'envoi de test : ${result}` };
}

/** La raison donnée par Meta, lisible : son message d'erreur s'il y en a un, sinon le code HTTP. */
async function describeMetaError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const err = JSON.parse(text)?.error;
    const detail = [err?.error_user_msg, err?.message].filter(Boolean)[0];
    if (detail) return `${detail} (code ${err?.code ?? res.status})`.slice(0, 500);
  } catch {
    // Réponse non JSON : on garde le texte brut ci-dessous.
  }
  return `HTTP ${res.status} ${text}`.trim().slice(0, 500);
}
