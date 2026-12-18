// Les messages sur Meta, en deux temps : « Envoi à Meta… » pendant qu'on attend
// sa réponse, puis le résultat — accepté ou refusé, avec la raison.
//
// Le serveur attend la réponse de Meta avant de rendre la carte déplacée
// (voir `reportLeadMove`), et joint le résultat sous `metaSend`. Pas de
// résultat = rien n'est parti : prospect saisi à la main, colonne que Meta ne
// suit pas, retour vers Meta non branché. On ne dit alors rien.

import toast from 'react-hot-toast';

const META_BLUE = '#0866FF';
const META_STYLE = {
  style: { borderLeft: `4px solid ${META_BLUE}` },
  iconTheme: { primary: META_BLUE, secondary: '#fff' },
};

type MetaSend = { status: 'accepted' | 'refused'; stage: 'qualified' | 'converted'; error?: string };

/**
 * Ce déplacement va-t-il partir chez Meta ? Deviné côté écran pour pouvoir dire
 * « Envoi à Meta… » tout de suite : un prospect venu d'un formulaire Meta
 * (`externalId` en `l:…`) déposé dans une colonne « bon prospect » ou « client ».
 * Ce n'est qu'une prévision — le serveur décide, et son résultat fait foi.
 */
export function expectsMetaSend(
  lead: { externalId?: string | null } | null | undefined,
  statusConfigs: { key: string }[],
  toKey: string,
): boolean {
  const role = (statusConfigs.find(c => c.key === toKey) as any)?.metaRole;
  return (role === 'qualified' || role === 'converted') && /^l:\d+$/.test(String(lead?.externalId ?? ''));
}

/**
 * Suit un déplacement de carte jusqu'à la réponse de Meta.
 *
 * `expected` : affiche « Envoi à Meta… » pendant l'attente, puis le remplace par
 * le résultat. Sans, rien n'est annoncé d'avance, mais un résultat venu du
 * serveur est tout de même affiché — la prévision peut se tromper, pas lui.
 */
export async function trackMetaSend<T>(expected: boolean, move: Promise<T>): Promise<T> {
  const id = expected ? toast.loading('Envoi à Meta…', META_STYLE) : undefined;
  let result: T;
  try {
    result = await move;
  } catch (err) {
    if (id) toast.error("Carte non déplacée : rien n'a été envoyé à Meta.", { id });
    throw err;
  }
  const send = (result as any)?.metaSend as MetaSend | undefined;
  if (!send) {
    if (id) toast.dismiss(id);
    return result;
  }
  const stage = send.stage === 'converted' ? 'client' : 'bon prospect';
  if (send.status === 'accepted') {
    toast.success(`Meta a bien reçu : ${stage}`, { id, duration: 4000, ...META_STYLE });
  } else {
    toast.error(`Meta a refusé l'envoi (${stage}) : ${send.error ?? 'raison inconnue'}`, { id, duration: 8000 });
  }
  return result;
}
