import { Fragment } from 'react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { AuthorAvatar } from './AuthorAvatar'

export function MessageAuthorHeader({ name, image, href, className, aside, afterName, collaborators, credits, children }) {
  const avatar = <AuthorAvatar name={name} image={image} />
  return (
    <CardHeader className={cn('flex items-start gap-3', className)}>
      {href ? (
        <Button asChild variant="ghost" size="icon" className="shrink-0" aria-label={`Profile for ${name}`}>
          <a href={href}>{avatar}</a>
        </Button>
      ) : (
        <div className="flex size-8 shrink-0 items-center justify-center">{avatar}</div>
      )}
      <div className={aside ? "min-w-0 shrink" : "min-w-0 flex-1"}>
        <CardTitle className={afterName ? "git-push-byline" : "break-all text-sm"}>
          {href ? <a className="hover:underline focus-visible:underline" href={href}>{name}</a> : name}
          {afterName}
          {collaborators?.length > 0 && <span className="break-words font-normal text-muted-foreground">
            <span aria-hidden="true">{' with '}</span><span className="sr-only">{' Contributors: '}</span>
            {collaborators.map(({ key, name, href }, index) => <Fragment key={key}>
              {index > 0 && ', '}
              {href ? <a className="underline-offset-2 hover:underline" href={href}>{name}</a> : name}
            </Fragment>)}
          </span>}
          {credits?.length > 0 && <span className="break-words font-normal text-muted-foreground">
            <span aria-hidden="true">{' with '}</span><span className="sr-only">{' Contributors: '}</span>
            {credits.map(({ key, name, href }, index) => <Fragment key={key}>
              {index > 0 && ', '}<a className="underline-offset-2 hover:underline" href={href}>{name}</a>
            </Fragment>)}
          </span>}
        </CardTitle>
        <CardDescription className="flex min-w-0 items-baseline gap-2">{children}</CardDescription>
      </div>
      {aside}
    </CardHeader>
  )
}
