/** Submission flow texts. Spread into the main dictionary. */
export const SUBMISSION_FR = {
  'submit.state.declaring': 'Envoi de votre candidature…',
  'submit.state.uploading': 'Téléversement des documents…',
  'submit.state.confirming': 'Vérification des documents…',
  'submit.progress': 'Progression des documents',
  'submit.done.title': 'Merci',
  'submit.done.text': 'Nous avons bien reçu votre candidature.',
  'submit.retry': 'Réessayer',
  'submit.error.title': "L'envoi a échoué",
  'submit.error.closed':
    "Les candidatures sont closes pour le moment. Votre dossier n'a pas été envoyé.",
  'submit.error.rateLimited': 'Trop de demandes. Patientez un moment, puis réessayez.',
  'submit.error.network':
    'Connexion impossible. Vérifiez votre connexion internet, puis réessayez. Vos données sont conservées.',
  'submit.error.validation':
    'Le serveur a refusé votre dossier. Vérifiez les champs et les documents, puis réessayez.',
  'submit.error.upload':
    'Certains documents n’ont pas pu être téléversés. Réessayez : seuls ces documents seront renvoyés.',
  'submit.error.server': 'Une erreur est survenue. Réessayez dans quelques instants.',
  'submit.error.fileTooLarge': 'Un fichier dépasse 10 Mo. Remplacez-le par un fichier plus léger.',
  'submit.error.totalTooLarge':
    'La taille totale des fichiers dépasse 50 Mo. Retirez ou réduisez des fichiers.',
} as const;

export const SUBMISSION_EN: Record<keyof typeof SUBMISSION_FR, string> = {
  'submit.state.declaring': 'Sending your application…',
  'submit.state.uploading': 'Uploading your documents…',
  'submit.state.confirming': 'Checking your documents…',
  'submit.progress': 'Document progress',
  'submit.done.title': 'Thank you',
  'submit.done.text': 'We have received your application.',
  'submit.retry': 'Try again',
  'submit.error.title': 'Submission failed',
  'submit.error.closed': 'Applications are closed at the moment. Your application was not sent.',
  'submit.error.rateLimited': 'Too many requests. Please wait a moment, then try again.',
  'submit.error.network':
    'Cannot connect. Check your internet connection, then try again. Your data is kept.',
  'submit.error.validation':
    'The server rejected your application. Check the fields and documents, then try again.',
  'submit.error.upload':
    'Some documents could not be uploaded. Try again: only those documents will be sent again.',
  'submit.error.server': 'Something went wrong. Please try again in a few moments.',
  'submit.error.fileTooLarge': 'A file is larger than 10 MB. Replace it with a smaller file.',
  'submit.error.totalTooLarge':
    'The total size of the files is above 50 MB. Remove or shrink some files.',
};
