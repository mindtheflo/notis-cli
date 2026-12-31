/**
 * The words of the comment pane, in English and French. `{n}` is an anchor number or a count, `{who}` an author and
 * `{answer}` an answer. A Space names its own anchors (a slide, a section) by passing `words` to `useComments`.
 */

import { NNBSP, fillWords, w, type Words } from '../../words';

export const COMMENT_WORDS = Object.freeze({
  comments: w('Comments', 'Commentaires'),
  thisAnchor: w('This item', 'Cet élément'),
  all: w('All', 'Tous'),
  // The header row's toggle on a page with items: not "All", so French never shows "Tous" twice beside the status.
  allItems: w('All items', 'Tous les éléments'),
  open: w('Open', 'Ouverts'),
  // Archived threads keep the stored Status `Resolved` and read Done (SPC-124, SPC-126).
  resolved: w('Done', 'Terminé'),
  resolvedFilter: w('Done', 'Terminés'),
  filter: w('Show comments', 'Afficher les commentaires'),
  filterLabel: w('{filter}: {status}', `{filter}${NNBSP}: {status}`),
  // The filter's first choice and the only one with a number: what waits for the viewer (a mention, an agent's
  // question, a reply in a comment thread they started or replied to). Never a total.
  waitingForYou: w('Waiting for you', 'En attente de toi'),
  waitingCount: w('{n} waiting', '{n} en attente'),
  // The toggle's own words on the header row: a lone icon said nothing (Flo, 2026-12-02: "I don't understand what this
  // button is about"). The hover says what it does.
  waitingToggle: w('For you', 'Pour toi'),
  waitingToggleHint: w('Show only the comments waiting for you', 'N’afficher que les commentaires qui t’attendent'),
  emptyWaiting: w('Nothing waits for you here.', 'Rien ne t’attend ici.'),
  // The Comments switch's Running and Later (SPC-2174, SPC-2173), and the card's Later: the thread is put off for the
  // viewer until a new reply comes, as the conversations' Later (H).
  emptyRunning: w('No agent is working on a comment here.', 'Aucun agent ne travaille sur un commentaire ici.'),
  emptyLater: w('Nothing put off here.', 'Rien de reporté ici.'),
  later: w('Later', 'Plus tard'),
  laterHint: w('Put off until a new reply', 'Reporter jusqu’à une nouvelle réponse'),
  laterNamed: w('Later: {excerpt}', `Plus tard${NNBSP}: {excerpt}`),
  backToFocus: w('Back to Focus', 'Remettre dans Focus'),
  backToFocusNamed: w('Back to Focus: {excerpt}', `Remettre dans Focus${NNBSP}: {excerpt}`),
  removeFilter: w('Remove the filter: {filter}', `Retirer le filtre${NNBSP}: {filter}`),
  // The pane's header row has no "..." since 2026-12-07 (Flo: "Remove the copy changes since last turn button on all
  // surfaces please and the three dot menu"); the word stays for Spaces that word it.
  paneMore: w('More', 'Plus'),
  // The card. Done is the check at its top right (the thread is archived and reads Done); "..." holds the rest.
  markDone: w('Done', 'Terminé'),
  threadMore: w('More', 'Plus'),
  threadMoreNamed: w('More for the comment thread: {excerpt}', `Plus pour le fil de commentaires${NNBSP}: {excerpt}`),
  replyMore: w('More', 'Plus'),
  replyMoreNamed: w('More for the reply: {excerpt}', `Plus pour la réponse${NNBSP}: {excerpt}`),
  changeWho: w('Change who it goes to', 'Changer le destinataire'),
  // Where a card sits when it quotes no words.
  placeWholePage: w('Whole page', 'Page entière'),
  placePoint: w('Point {n}', 'Point {n}'),
  placePointOn: w('Point {n} on {item}', 'Point {n} sur {item}'),
  placeTime: w('At {time}', 'À {time}'),
  // A question with choices reads like a question in a conversation: the asker's pick, and a way to answer otherwise.
  recommended: w('Recommended', 'Recommandé'),
  otherOption: w('Other', 'Autre'),
  otherOptionHint: w('Write your own answer', 'Écris ta propre réponse'),
  // Who a reply box names when a Notis thread holds the comment thread and nothing says what runs it.
  notis: w('Notis', 'Notis'),
  toWho: w('To {who}', 'À {who}'),
  // The cross on a new comment's pill line, where there is no Escape key (a phone).
  discardComment: w('Discard this comment', 'Abandonner ce commentaire'),
  status: w('Status', 'Statut'),
  scope: w('Show', 'Afficher'),
  // No button of the pane says it since 2026-12-07; a Space's own Copy changes button may (`controller.copyChanges`).
  copy: w('Copy changes since last turn', 'Copier les changements depuis le dernier tour'),
  copiedOne: w('Copied 1 change', '1 changement copié'),
  copiedMany: w('Copied {n} changes', '{n} changements copiés'),
  copyFailed: w('Could not copy. Try again.', 'Copie impossible. Réessaie.'),
  anchorLabel: w('Item {n}', 'Élément {n}'),
  reply: w('Reply', 'Répondre'),
  replyToReopen: w('Reply', 'Répondre'),
  newComment: w('New comment', 'Nouveau commentaire'),
  // "{anchor}" is the anchor's own name from `anchorLabel` ("Slide 2"); "{n}" stays filled for older overrides.
  newCommentOn: w('New comment on {anchor}', 'Nouveau commentaire sur {anchor}'),
  newCommentWhole: w('New comment on all of {anchor}', 'Nouveau commentaire sur {anchor} en entier'),
  commentOnAnchor: w('Comment on all of {anchor}', 'Commenter {anchor} en entier'),
  pinHint: w('Click where the comment goes.', 'Clique là où va le commentaire.'),
  zoneHint: w('Click to pin a spot, or hold and drag to mark a zone.',
    'Clique pour épingler un point, ou maintiens et fais glisser pour marquer une zone.'),
  commentPlaceholder: w('Add a comment', 'Ajouter un commentaire'),
  send: w('Send', 'Envoyer'),
  cancel: w('Cancel', 'Annuler'),
  resolve: w('Archive', 'Archiver'),
  reopen: w('Unarchive', 'Désarchiver'),
  // Accessible names of a card's buttons say which comment they act on: "{excerpt}" is the start of its text.
  archiveThread: w('Archive the comment thread: {excerpt}', `Archiver le fil de commentaires${NNBSP}: {excerpt}`),
  unarchiveThread: w('Unarchive the comment thread: {excerpt}', `Désarchiver le fil de commentaires${NNBSP}: {excerpt}`),
  deleteThreadNamed: w('Delete the comment thread: {excerpt}', `Supprimer le fil de commentaires${NNBSP}: {excerpt}`),
  copyLinkNamed: w('Copy the link to the comment thread: {excerpt}', `Copier le lien du fil de commentaires${NNBSP}: {excerpt}`),
  // A reply's own Copy link: the link opens the reply's comment thread.
  copyReplyLinkNamed: w('Copy the link to the reply: {excerpt}', `Copier le lien de la réponse${NNBSP}: {excerpt}`),
  // The viewer's own reply reads "your reply" on both its buttons; someone else's reads "{who}’s reply".
  deleteReplyOf: w('Delete {who}’s reply: {excerpt}', `Supprimer la réponse de {who}${NNBSP}: {excerpt}`),
  deleteYourReply: w('Delete your reply: {excerpt}', `Supprimer ta réponse${NNBSP}: {excerpt}`),
  editRootNamed: w('Edit your comment: {excerpt}', `Modifier ton commentaire${NNBSP}: {excerpt}`),
  editReplyNamed: w('Edit your reply: {excerpt}', `Modifier ta réponse${NNBSP}: {excerpt}`),
  archived: w('Comment thread archived.', 'Fil de commentaires archivé.'),
  unarchived: w('Comment thread back in Open.', 'Fil de commentaires de retour dans Ouverts.'),
  delete: w('Delete', 'Supprimer'),
  copyLink: w('Copy link', 'Copier le lien'),
  // Hands another person's comment to the viewer's agent, in the conversation the comment thread is linked to.
  forward: w('Forward to conversation', 'Transférer dans le chat'),
  forwardTo: w('Forward to {title}', 'Transférer dans {title}'),
  forwarded: w('Forwarded to your conversation', 'Transféré dans ta conversation'),
  forwardedTo: w('Forwarded to {title}', 'Transféré dans {title}'),
  forwardFailed: w('Could not forward this comment. Try again.', 'Impossible de transférer ce commentaire. Réessaie.'),
  showOnPage: w('Show on page', 'Voir sur la page'),
  showOnPageOf: w('Show on page: {place}', `Voir sur la page${NNBSP}: {place}`),
  linkCopied: w('Link copied', 'Lien copié'),
  linkCopyFailed: w('The link could not be copied.', 'Le lien n’a pas pu être copié.'),
  deleteThread: w('Delete the comment thread', 'Supprimer le fil de commentaires'),
  deleteComment: w('Delete this comment', 'Supprimer ce commentaire'),
  threadDeleted: w('Comment thread deleted.', 'Fil de commentaires supprimé.'),
  commentDeleted: w('Comment deleted', 'Commentaire supprimé'),
  // Earlier replies fold into this one line; a press opens them (SPC-1630).
  earlierReply: w('1 earlier reply', '1 réponse précédente'),
  earlierReplies: w('{n} earlier replies', '{n} réponses précédentes'),
  // A comment taller than about six lines is cropped; the link opens it in place and folds it back.
  showMore: w('Show more', 'Afficher plus'),
  showLess: w('Show less', 'Afficher moins'),
  commentDeletedToast: w('Comment deleted.', 'Commentaire supprimé.'),
  edit: w('Edit', 'Modifier'),
  editRoot: w('Edit comment', 'Modifier le commentaire'),
  editReply: w('Edit reply', 'Modifier la réponse'),
  editComment: w('Edit your comment', 'Modifier ton commentaire'),
  save: w('Save', 'Enregistrer'),
  edited: w('edited', 'modifié'),
  // Not shown since delete happens at once with Undo (SPC-133); kept for Spaces that still override them.
  deleteTitle: w('Delete this comment thread?', `Supprimer ce fil de commentaires${NNBSP}?`),
  deleteBody: w('It disappears from the page. The next copy still tells agents you deleted it.',
    'Il disparaît de la page. La prochaine copie indique quand même aux agents que tu l’as supprimé.'),
  // An agent's ask, one sentence each: "{who}" is shown bold. `needs` with `needCheck`, `needChoice` and `needInput`
  // (the group names of the answer buttons) are kept for Spaces that override them.
  askCheck: w('{who} needs your check on the change', '{who} a besoin de ta validation du changement'),
  askChoice: w('{who} needs a choice', '{who} a besoin d’un choix'),
  askInput: w('{who} needs a file or text', '{who} a besoin d’un fichier ou de texte'),
  needs: w('{who} needs', '{who} a besoin de'),
  needCheck: w('Your check on the change', 'Ta validation du changement'),
  needChoice: w('A choice', 'Un choix'),
  needInput: w('A file or text', 'Un fichier ou du texte'),
  looksGood: w('Looks good', 'Ça me va'),
  undo: w('Undo', 'Annuler le changement'),
  attach: w('Attach a file', 'Joindre un fichier'),
  attachments: w('Pictures and files', 'Images et fichiers'),
  enlarge: w('Open {name} larger', 'Agrandir {name}'),
  paste: w('Paste text', 'Coller du texte'),
  // "{answer}" loses its closing punctuation first, so "waits." never reads "waits., sent".
  sent: w('{answer}, sent to the agent', '{answer}, envoyé à l’agent'),
  // A choice picked in a comment waits 5 seconds before it is sent, with the Undo notification (SPC-2910).
  answerSending: w('“{answer}” sends in a moment', `«${NNBSP}{answer}${NNBSP}» part dans un instant`),
  undoAnswer: w('Undo', 'Annuler'),
  // An input ask's answer is the reply under it: the ask says it was answered without repeating the text.
  answeredInput: w('Answered below, sent to the agent', 'Répondu ci-dessous, envoyé à l’agent'),
  example: w('Example', 'Exemple'),
  emptyAnchor: w('No comments here yet.', 'Aucun commentaire ici pour le moment.'),
  emptyAll: w('No comments yet.', 'Aucun commentaire pour le moment.'),
  emptyResolved: w('No done comments.', 'Aucun commentaire terminé.'),
  // Read out while the first read of the comments has not settled (placeholders show, never an empty list).
  loadingComments: w('Loading comments', 'Chargement des commentaires'),
  sendKept: w('That comment could not be sent. It comes back once you finish this one.',
    'Ce commentaire n’a pas pu être envoyé. Il reviendra quand tu auras terminé celui-ci.'),
  saveError: w('Could not save that change. Try again.', 'Impossible d’enregistrer ce changement. Réessaie.'),
  deletePartial: w('Some comments could not be deleted. Try again.', 'Certains commentaires n’ont pas pu être supprimés. Réessaie.'),
  // An agent's input ask (Needs input): the answer goes back as a reply.
  answerPlaceholder: w('Your answer', 'Ta réponse'),
  sendAnswer: w('Send the answer', 'Envoyer la réponse'),
  textOnly: w('Only text files can be attached here.', 'Seuls les fichiers texte peuvent être joints ici.'),
  attachFiles: w('Attach pictures or files', 'Joindre des images ou des fichiers'),
  dropFiles: w('Drop to attach', 'Dépose pour joindre'),
  fileUploading: w('Uploading {name}, {percent}%', `Envoi de {name}, {percent}${NNBSP}%`),
  fileReady: w('{name}, ready to send', '{name}, prêt à envoyer'),
  fileRemove: w('Remove {name}', 'Retirer {name}'),
  fileRetry: w('Try {name} again', 'Réessayer {name}'),
  fileTooLarge: w('{name} is over {size} MB. Attach a smaller file.', `{name} dépasse {size}${NNBSP}Mo. Joins un fichier plus léger.`),
  fileType: w('{name} cannot be attached. Attach a picture, a PDF, an office document or a text file.',
    '{name} ne peut pas être joint. Joins une image, un PDF, un document bureautique ou un fichier texte.'),
  fileEmpty: w('{name} is empty.', '{name} est vide.'),
  fileFailed: w('{name} did not upload. Your comment is kept: try again.',
    `{name} n’a pas été envoyé. Ton commentaire est gardé${NNBSP}: réessaie.`),
  fileTooMany: w('Attach up to {n} files to one comment.', 'Joins jusqu’à {n} fichiers à un commentaire.'),
  filesUnavailable: w('These comments take text only.', 'Ces commentaires acceptent seulement du texte.'),
  newActivity: w('New since last turn', 'Nouveau depuis le dernier tour'),
  fromAgent: w('From {name}', 'De {name}'),
  openAgentThread: w('Open the thread of {name}', 'Ouvrir la conversation de {name}'),
  // What an agent ran on, in its hover card: the same words as the chat timeline's runtime card (AgentTimeline badge*,
  // ManagerRuntime modeLabels and speedLabels in the Portal catalogues).
  runtimeIntelligence: w('Intelligence: {mode}', `Intelligence${NNBSP}: {mode}`),
  runtimeEffort: w('Reasoning effort: {effort}', `Effort de réflexion${NNBSP}: {effort}`),
  runtimeIntelligenceUnavailable: w('Intelligence unavailable', 'Intelligence indisponible'),
  runtimeSpeed: w('Speed: {speed}', `Vitesse${NNBSP}: {speed}`),
  runtimeSpeedUnavailable: w('Speed unavailable', 'Vitesse indisponible'),
  runtimeModel: w('Model: {model}', `Modèle${NNBSP}: {model}`),
  runtimeModeLow: w('Low', 'Faible'),
  runtimeModeMedium: w('Medium', 'Moyen'),
  runtimeModeHigh: w('High', 'Élevé'),
  runtimeSpeedPriority: w('Fast', 'Rapide'),
  runtimeSpeedNormal: w('Standard', 'Standard'),
  runtimeSpeedFlex: w('Economy', 'Économique'),
  // A comment thread snoozed on a usage limit (NOT-504): its agent ran out of usage on a pinned harness and waits for
  // the reset under Later, never Running and never failed. The same words as the Manager's snooze card. `{time}` is
  // the reset in the viewer's own time ("14:20", "Mon 14:20"), `{engine}` the harness ("Claude Code").
  usageLimitTitle: w('Usage limit reached', 'Limite d’utilisation atteinte'),
  usageLimitResets: w('Resets {time}', 'Reprise à {time}'),
  usageLimitWaiting: w('Waiting for usage to come back', 'En attente du retour de l’utilisation'),
  usageLimitBody: w('{engine} is out of usage. Snoozed until the reset.', '{engine} n’a plus d’utilisation. En veille jusqu’à la reprise.'),
  usageLimitHeld: w('{n} held', '{n} en attente'),
  usageLimitResumeNow: w('Resume now', 'Reprendre maintenant'),
  usageLimitAutoResume: w('Resume at reset', 'Reprendre à la réinitialisation'),
  usageLimitSwitchAuto: w('Switch to Auto', 'Passer en Auto'),
  usageLimitContinuesOn: w('Continues on {engine} · {level}', 'Continue sur {engine} · {level}'),
  usageLimitStop: w('Stop', 'Arrêter'),
  usageLimitFailed: w('That did not go through. Try again.', 'Ça n’est pas passé. Réessaie.'),
  // Above the reply box of a snoozed thread: `{resume}` is the Resume now button.
  usageLimitReplyWaitsAt: w('Your reply waits until {engine} is back at {time}, or {resume}.',
    'Ta réponse attend le retour de {engine} à {time}, ou {resume}.'),
  usageLimitReplyWaits: w('Your reply waits until {engine} is back, or {resume}.', 'Ta réponse attend le retour de {engine}, ou {resume}.'),
  // On the person's reply written while the thread is snoozed: it is sent when the agent resumes.
  usageLimitHeldReply: w('Held until reset', 'En attente de la reprise'),
  pin: w('{who}: {body}', `{who}${NNBSP}: {body}`),
  zone: w('{who}, on a zone: {body}', `{who}, sur une zone${NNBSP}: {body}`),
  // Comments on a passage of the text (`usePassageComments`).
  comment: w('Comment', 'Commenter'),
  commentOnSelection: w('Comment on the selected text', 'Commenter le texte sélectionné'),
  openFieldComments: w('Open the comments on this field', 'Ouvrir les commentaires de ce champ'),
  // SPC-123: the passage is found again from its surrounding words; when it is gone the old quote stays, open.
  textChanged: w('Passage changed', 'Passage modifié'),
  textChangedHint: w('These words are no longer in the text. The comment stays open.',
    'Ces mots ne sont plus dans le texte. Le commentaire reste ouvert.'),
  selectToComment: w('Select a passage to comment on it.', 'Sélectionne un passage pour le commenter.'),
  inGroup: w('{n} on {group}', '{n} sur {group}'),
  closeComments: w('Close comments', 'Fermer les commentaires'),
  readError: w('Comments could not be read.', 'Impossible de lire les commentaires.'),
  // Where a reply goes (SPC-117) and where a new comment goes (SPC-114). A manager thread is a "thread" in English (the
  // truths' "New Claude thread") and a "conversation" in French; a comment thread stays a "fil de commentaires".
  goesTo: w('Goes to', 'Va à'),
  ownerThread: w('Thread', 'Conversation'),
  goesToNew: w('a new thread', 'une nouvelle conversation'),
  goesToNewHarness: w('a new {harness} thread', 'une nouvelle conversation {harness}'),
  // SPC-535, SPC-536: a comment thread an agent outside Notis holds (it declared itself on a Notis CLI call). A reply
  // stays with it: Notis wakes nobody, and the agent reads it when it checks.
  externalAuthor: w('External', 'Externe'),
  reportedRuntime: w('Reported by the agent', 'Indiqué par l’agent'),
  agentSession: w('Session · {name}', 'Session · {name}'),
  agentRunsOn: w('Runs on {provider} via {surface}', 'Sur {provider} via {surface}'),
  managedAuthor: w('Notis', 'Notis'),
  notisCloud: w('Notis Cloud', 'Notis Cloud'),
  attrPlace: w('Place', 'Lieu'),
  attrHarness: w('Harness', 'Moteur'),
  attrThread: w('Thread', 'Fil'),
  attrSettings: w('Settings', 'Réglages'),
  attrSession: w('Session', 'Session'),
  attrModel: w('Model', 'Modèle'),
  attrIntelligence: w('Intelligence', 'Intelligence'),
  attrSpeed: w('Speed', 'Vitesse'),
  // After the name of a person who is not signed in (a public viewer).
  guestAuthor: w('Guest', 'Invité'),
  agentDetails: w('Run details', 'Détails'),
  outsideNotis: w('outside Notis', 'hors de Notis'),
  outsideAgentTitle: w('{name} works outside Notis and reads replies when it checks',
    '{name} travaille hors de Notis et lit les réponses quand il les consulte'),
  replyToWho: w('Reply to {who}', 'Répondre à {who}'),
  outsideUnread: w('{who} has not read it yet', 'Pas encore lu par {who}'),
  outsideRead: w('Read by {who}', 'Lu par {who}'),
  agentHarness: w('Runs on {harness}', 'Tourne sur {harness}'),
  // Read out while the Goes to line is still loading (no destination shown yet).
  goesToLoading: w('Finding where this goes', 'Recherche de la destination'),
  change: w('Change', 'Changer'),
  changeThread: w('Change the thread this goes to', 'Changer la conversation de destination'),
  openLinkedThread: w('Open {title} in the chat', 'Ouvrir {title} dans le chat'),
  openThread: w('Open the thread in the chat', 'Ouvrir la conversation dans le chat'),
  openThreadNamed: w('{open}, for the comment: {excerpt}', `{open}, pour le commentaire${NNBSP}: {excerpt}`),
  toThread: w('To {title}', 'À {title}'),
  toNew: w('To a new thread', 'À une nouvelle conversation'),
  toNobody: w('To no thread', 'À aucune conversation'),
  goesToNobody: w('no thread', 'aucune conversation'),
  toPick: w('Choose a thread', 'Choisis une conversation'),
  toNewHarness: w('To a new {harness} thread', 'À une nouvelle conversation {harness}'),
  // SPC-1540: words that @mention only people go to them; no agent wakes.
  toPeople: w('To {names} · wakes no agent', 'À {names} · ne réveille aucun agent'),
  forPeople: w('For {names} · wakes no agent', 'Pour {names} · ne réveille aucun agent'),
  namesAnd: w('{names} and {last}', '{names} et {last}'),
  pickThread: w('Choose the thread this comment goes to', 'Choisir la conversation où va ce commentaire'),
  // While a picked thread is being linked: the Goes to line already names it.
  linking: w('Saving where this goes', 'Enregistrement de la destination'),
  // Grouping on the Space home (SPC-116).
  pageN: w('Page {n}', 'Page {n}'),
  wholeSpace: w('This Space', 'Ce Space'),
  thisPage: w('This page', 'Cette page'),
  // Comment modes (SPC-118).
  newCommentMenu: w('New comment', 'Nouveau commentaire'),
  modeText: w('On words', 'Sur des mots'),
  modePoint: w('On a point', 'Sur un point'),
  modeBox: w('On a box', 'Sur une zone'),
  modeItems: w('On items', 'Sur des éléments'),
  modeTime: w('At this moment', 'À ce moment'),
  modePage: w('On the whole page', 'Sur toute la page'),
  hintPoint: w('Point at something to comment.', 'Pointe un élément pour commenter.'),
  hintBox: w('Drag a box over what you mean.', 'Trace une zone sur ce que tu veux dire.'),
  hintText: w('Select words to comment on them.', 'Sélectionne des mots pour les commenter.'),
  hintItems: w('Pick the items to comment on.', 'Choisis les éléments à commenter.'),
  hintCancel: w('Esc cancels.', 'Échap annule.'),
  toolBar: w('Comment tools', 'Outils de commentaire'),
  closeToolBar: w('Close comment tool bar', 'Fermer la barre d’outils de commentaire'),
  toggleToolBar: w('Show or hide the comment tools', 'Afficher ou masquer les outils de commentaire'),
  newCommentPage: w('New comment on the whole page', 'Nouveau commentaire sur toute la page'),
  newCommentItems: w('New comment on {n} items', 'Nouveau commentaire sur {n} éléments'),
  newCommentItem: w('New comment on 1 item', 'Nouveau commentaire sur 1 élément'),
  newCommentTime: w('New comment at {time}', 'Nouveau commentaire à {time}'),
  newCommentText: w('New comment on these words', 'Nouveau commentaire sur ces mots'),
  itemsLabel: w('{n} items', '{n} éléments'),
  // The items a comment is on, named: the first few titles, then "+{n}" for the rest (SPC-463).
  moreItems: w('{items} +{n}', '{items} +{n}'),
  // Keyboard shortcut (Cmd/Ctrl+Enter): move to the next comment (same behavior as auto-advance).
  nextComment: w('Move to the next comment', 'Passer au commentaire suivant'),
}) satisfies Readonly<Record<string, Words>>;

export type CommentWordKey = keyof typeof COMMENT_WORDS;
export type CommentWords = Readonly<Record<CommentWordKey, Words>>;

/** The pane's words with a Space's own wording on top (for example "This slide" for `thisAnchor`). */
export function commentWords(overrides?: Partial<Record<CommentWordKey, Words>>): CommentWords {
  return overrides ? Object.freeze({ ...COMMENT_WORDS, ...overrides }) : COMMENT_WORDS;
}

/** "Copied 3 changes". */
export function commentCopiedWords(words: CommentWords, n: number): Words {
  return n === 1 ? words.copiedOne : fillWords(words.copiedMany, { n });
}
