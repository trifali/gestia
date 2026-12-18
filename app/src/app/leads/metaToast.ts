// Le message « envoyé à Meta », affiché seulement quand c'est vrai.
//
// Le serveur attend la réponse de Meta avant de rendre la carte déplacée
// (voir `reportLeadMove`), et joint le résultat sous `metaSend`. Pas de
// résultat = rien n'est parti : prospect saisi à la main, colonne que Meta ne
// suit pas, retour vers Meta non branché. On ne dit alors rien.

import toast from 'react-hot-toast';

const META_BLUE = '#0866FF';

export function announceMetaSend(result: unknown): void {
  const send = (result as any)?.metaSend as
    | { status: 'accepted' | 'refused'; stage: 'qualified' | 'converted'; error?: string }
    | undefined;
  if (!send) return;
  const stage = send.stage === 'converted' ? 'client' : 'bon prospect';
  if (send.status === 'accepted') {
    toast.success(`Envoyé à Meta : ${stage}`, {
      duration: 4000,
      style: { borderLeft: `4px solid ${META_BLUE}` },
      iconTheme: { primary: META_BLUE, secondary: '#fff' },
    });
  } else {
    toast.error(`Meta a refusé l'envoi (${stage}) : ${send.error ?? 'raison inconnue'}`, { duration: 8000 });
  }
}
