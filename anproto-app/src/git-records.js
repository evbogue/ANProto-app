import { createBrowserStore } from '../../shared/client/runtime/browser-store.js'
export { gitRepositoryDisplayName, gitCardType, gitRepositoryId, gitCardLinks, withGitActivity, acceptGitFeedRecord, gitFeedRows, gitPushGroups } from '../../shared/client/git-feed.js'

export const gitStore = createBrowserStore('wiredove-shadcn-peer-records-git')
