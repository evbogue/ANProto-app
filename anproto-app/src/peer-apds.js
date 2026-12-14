import { openPeerStorage } from './peer-sync'

export let apds

export async function preparePeerStorage() {
  apds = await openPeerStorage()
}
