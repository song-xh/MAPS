import { t } from './i18n'
import { WorkbenchError } from './api'
import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { AlertCircle, LoaderCircle } from 'lucide-react'

const buttonVariants = cva('btn', {
  variants: {
    variant: { default: 'primary', outline: 'outline', ghost: 'ghost', destructive: 'danger' },
    size: { default: '', sm: 'sm', icon: 'icon' },
  },
  defaultVariants: { variant: 'default', size: 'default' },
})
type Props = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }
export const Button = forwardRef<HTMLButtonElement, Props>(
  ({ asChild, className, variant, size, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return <Comp ref={ref} className={buttonVariants({ variant, size, className })} {...props} />
  },
)
export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null
  const raw = error instanceof Error ? error.message : String(error)
  const code = error instanceof WorkbenchError ? error.code : undefined
  const hint = code && t(code) !== code && t(raw) === raw ? t(code) : ''
  return (
    <div role="alert" className="alert">
      <AlertCircle size={17} />
      <span>
        {hint && <strong>{hint} </strong>}
        {t(raw)}
      </span>
    </div>
  )
}
export function Loading({ text = 'Loading workspace…' }: { text?: string }) {
  return (
    <div className="loading">
      <LoaderCircle className="spin" size={20} />
      {t(text)}
    </div>
  )
}
export function Status({ status }: { status: string }) {
  return <span className={'status ' + status}>{t(status)}</span>
}
