import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export function FeedTabs({ value, onValueChange, showActivity, unread = 0, actions, children }) {
  const views = showActivity ? ['Everyone', 'Following', 'Activity'] : ['Everyone', 'Following']
  return <Tabs value={value} onValueChange={onValueChange} activationMode="manual" className="gap-3">
    <div className="flex items-center gap-2">
      <TabsList aria-label="Social feed" className="grid min-w-0 flex-1 auto-cols-fr grid-flow-col group-data-horizontal/tabs:h-11">
        {views.map(label => <TabsTrigger key={label} value={label} className="min-w-0">
          {label}
          {label === 'Activity' && unread > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
            {unread > 99 ? '99+' : unread}<span className="sr-only"> unread {unread === 1 ? 'item' : 'items'}</span>
          </span>}
        </TabsTrigger>)}
      </TabsList>
      {actions}
    </div>
    {views.map(label => <TabsContent key={label} value={label} className="min-w-0 space-y-5 text-base">
      {label === value && children}
    </TabsContent>)}
  </Tabs>
}
