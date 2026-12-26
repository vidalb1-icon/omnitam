import { createContext, useContext } from 'react'
import type { Label } from '../shared/description.ts'

/** The words of the template itself. The words of the app come from its description. */
const en = {
  sign_in: 'Sign in', sign_out: 'Sign out', email: 'Email', password: 'Password', language: 'Language', menu: 'Menu',
  add: 'Add', save: 'Save', cancel: 'Cancel', delete: 'Delete', search: 'Search', yes: 'Yes', no: 'No',
  previous: 'Previous', next: 'Next', loading: 'Loading…', required_mark: 'required', open: 'Open',
  no_records: 'Nothing here yet.', no_matches: 'Nothing matches your search.',
  empty_app: 'There is no page for you to open yet.',
  confirm_delete: 'Delete for good?',
  required: 'Fill in this field.', invalid: 'This value is not valid.', not_allowed: 'Choose one of the allowed values.',
  too_many_decimals: 'This number has too many decimals.', not_unique: 'Another record already has this value.',
  wrong_credentials: 'Wrong email or password.', too_many_attempts: 'Too many attempts. Wait a minute and try again.',
  invalid_values: 'Correct the marked fields.', not_found: 'This page or record does not exist, or you cannot see it.',
  forbidden: 'Your role does not allow this.', changed_by_someone_else: 'Someone else saved this record. Reload the page to see their changes.',
  app_changed: 'The app changed while this form was open. Check the form and save again.',
  nothing_published: 'No app is published yet.', offline: 'The server cannot be reached.', server_error: 'Something went wrong. Try again.',
}
type Word = keyof typeof en

const fr: Record<Word, string> = {
  sign_in: 'Se connecter', sign_out: 'Se déconnecter', email: 'E-mail', password: 'Mot de passe', language: 'Langue', menu: 'Menu',
  add: 'Ajouter', save: 'Enregistrer', cancel: 'Annuler', delete: 'Supprimer', search: 'Rechercher', yes: 'Oui', no: 'Non',
  previous: 'Précédent', next: 'Suivant', loading: 'Chargement…', required_mark: 'obligatoire', open: 'Ouvrir',
  no_records: 'Rien pour le moment.', no_matches: 'Aucun résultat pour cette recherche.',
  empty_app: 'Aucune page ne vous est encore accessible.',
  confirm_delete: 'Supprimer définitivement ?',
  required: 'Remplissez ce champ.', invalid: 'Cette valeur n’est pas valide.', not_allowed: 'Choisissez une des valeurs autorisées.',
  too_many_decimals: 'Ce nombre a trop de décimales.', not_unique: 'Un autre enregistrement a déjà cette valeur.',
  wrong_credentials: 'E-mail ou mot de passe incorrect.', too_many_attempts: 'Trop de tentatives. Réessayez dans une minute.',
  invalid_values: 'Corrigez les champs signalés.', not_found: 'Cette page ou cet enregistrement n’existe pas, ou vous n’y avez pas accès.',
  forbidden: 'Votre rôle ne le permet pas.', changed_by_someone_else: 'Quelqu’un d’autre a enregistré cette fiche. Rechargez la page pour voir ses modifications.',
  app_changed: 'L’application a changé pendant la saisie. Vérifiez le formulaire et enregistrez à nouveau.',
  nothing_published: 'Aucune application n’est encore publiée.', offline: 'Le serveur est injoignable.', server_error: 'Une erreur est survenue. Réessayez.',
}

export function speak(language: string, fallback: string) {
  const words = language === 'fr' ? fr : en
  return {
    language,
    /** The person's own way of writing dates and numbers, such as British dates in English. */
    locale: navigator.languages.find((x) => x === language || x.startsWith(`${language}-`)) ?? language,
    /** A text of the template. An unknown error code reads as a general error. */
    t: (word: string) => words[word as Word] ?? words.server_error,
    /** A text of the app, in the default language when the translation is missing. */
    l: (label: Label) => label[language] ?? label[fallback] ?? '',
  }
}

export const Language = createContext(speak('en', 'en'))
export const useLanguage = () => useContext(Language)
