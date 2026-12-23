// The form of the opening screens, its fields, and what may be typed in them. The parents' area
// sets passwords with it too.
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { codeOf, messageFor } from '../errors'
import { Button, Field, PasswordField } from '../ui'
import { cleanUsername } from '../username'

export type Values = Record<string, string>
/** What is wrong, by field name; `form` is for what belongs to no field. */
export type Errors = Record<string, string>

const FIELD_OF: Record<string, string> = {
  BAD_CODE: 'code', USERNAME_TAKEN: 'username', BAD_USERNAME: 'username',
  user_already_exists: 'email', email_exists: 'email',
  email_address_invalid: 'email', email_address_not_authorized: 'email', weak_password: 'password'
}
/** The field that an error is about, if any. */
export const fieldOf = (code: string): string | undefined => FIELD_OF[code]

export const errorsFor = (code: string): Errors => ({ [fieldOf(code) ?? 'form']: messageFor(code) })

export const filled = (value = '') => value.trim() !== ''

function passwordError(value: string) {
  if (value.length < 8) return 'הסיסמה צריכה להיות באורך של לפחות 8 תווים.'
  // The server's limit. A Hebrew letter counts as two.
  if (new TextEncoder().encode(value).length > 72) return 'הסיסמה ארוכה מדי. כדאי סיסמה קצרה יותר.'
}

const CHECKS: Record<string, (value: string) => string | false | undefined> = {
  name: value => !filled(value) && 'איך קוראים לך?',
  username: value => cleanUsername(value) === null && messageFor('BAD_USERNAME'),
  password: passwordError,
  code: value => !filled(value) && 'צריך את קוד ההצטרפות.',
  home: value => !filled(value) && 'איך נקרא לבית?',
  email: value => !/^\S+@\S+\.\S+$/.test(value.trim()) && 'צריך כתובת אימייל.',
  pin: value => !/^\d{4,6}$/.test(value) && 'הקוד הסודי הוא 4 עד 6 ספרות.'
}

/** The mistakes in the fields that were shown, or nothing. */
export function mistakes(values: Values): Errors | undefined {
  const wrong: Errors = {}
  for (const [field, value] of Object.entries(values)) {
    const message = CHECKS[field]?.(value)
    if (message) wrong[field] = message
  }
  if (values.again !== undefined && values.again !== values.pin) wrong.again = 'שני הקודים לא זהים.'
  return Object.keys(wrong).length ? wrong : undefined
}

type FormProps = {
  submit: string
  /** Returns what is wrong, or throws an AppError. */
  onSubmit: (values: Values) => Promise<Errors | void>
  /** What turned out to be wrong elsewhere, after the form was sent. */
  found?: Errors
  children: (errors: Errors) => ComponentChildren
}

export function Form({ submit, onSubmit, found, children }: FormProps) {
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => { if (found) setErrors(found) }, [found])
  useEffect(() => { form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus() }, [errors])

  async function send(e: Event) {
    e.preventDefault()
    if (busy) return
    const values = Object.fromEntries(new FormData(form.current!)) as Values
    setBusy(true)
    setErrors({})
    try {
      setErrors((await onSubmit(values)) ?? {})
    } catch (e) {
      setErrors(errorsFor(codeOf(e)))
    }
    setBusy(false)
  }

  return (
    // Our own messages, in Hebrew, instead of the browser's in its own language.
    <form ref={form} noValidate onSubmit={send}>
      {children(errors)}
      {errors.form && <p class="error" role="alert">{errors.form}</p>}
      <Button type="submit" disabled={busy}>{busy ? 'רק רגע...' : submit}</Button>
    </form>
  )
}

type FieldProps = { value?: string; error?: string; hint?: string }

export const NameField = ({ value, ...rest }: FieldProps) =>
  <Field name="name" label="השם שלך" autocomplete="given-name" maxLength={30} defaultValue={value} {...rest} />

export const UsernameField = ({ value, ...rest }: FieldProps) =>
  <Field name="username" label="שם משתמש" autocomplete="username" autocapitalize="none" spellcheck={false} dir="auto"
    hint="אותיות בעברית או באנגלית, וגם ספרות. לפחות 2." defaultValue={value} {...rest} />

export const NewPasswordField = ({ value, ...rest }: FieldProps) =>
  <PasswordField name="password" autocomplete="new-password" hint="לפחות 8 תווים" defaultValue={value} {...rest} />

export const CodeField = ({ value, ...rest }: FieldProps) =>
  <Field name="code" label="קוד ההצטרפות" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck={false}
    defaultValue={value} {...rest} />

export const EmailField = ({ value, ...rest }: FieldProps) =>
  <Field name="email" label="אימייל" type="email" autocomplete="email" dir="ltr" defaultValue={value} {...rest} />

export const PinFields = ({ value, errors }: { value?: string; errors: Errors }) => (
  <>
    <Field name="pin" label="קוד סודי להורים" type="password" inputMode="numeric" autocomplete="off" maxLength={6}
      hint="4 עד 6 ספרות, לאזור ההורים" defaultValue={value} error={errors.pin} />
    <Field name="again" label="שוב את הקוד הסודי" type="password" inputMode="numeric" autocomplete="off" maxLength={6}
      defaultValue={value} error={errors.again} />
  </>
)
