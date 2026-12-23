// The join code of a home that was just opened.
import { Button, Card, ShareJoinCode } from '../ui'

const NEW_HOME = 'hc.showCode'
// The home may have been opened, and only the answer lost. Not worth remembering for longer.
let perhaps = false

/** Remembers, over a reload too, that the owner has yet to see a new home's join code. */
export const newHome = {
  opening: () => localStorage.setItem(NEW_HOME, '1'),
  /** No answer came. */
  unsure() {
    localStorage.removeItem(NEW_HOME)
    perhaps = true
  },
  pending: () => perhaps || localStorage.getItem(NEW_HOME) !== null,
  done() {
    localStorage.removeItem(NEW_HOME)
    perhaps = false
  }
}

export function NewHome({ code, onDone }: { code: string; onDone: () => void }) {
  return (
    <>
      <h2>הבית מוכן!</h2>
      <Card class="wide">
        <p>זה קוד ההצטרפות. שולחים אותו לבני הבית, ואז מאשרים את הבקשות.</p>
        <ShareJoinCode code={code} />
      </Card>
      <p>הקוד יחכה לכם גם באזור ההורים.</p>
      <div class="stack"><Button variant="plain" onClick={onDone}>ממשיכים</Button></div>
    </>
  )
}
