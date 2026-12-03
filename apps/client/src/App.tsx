import { useEffect } from 'react'
import { GameScene } from './game/GameScene'
import { resumeSavedSession } from './net/session'
import { useUi } from './state/store'
import { Hud } from './ui/Hud'
import { Lobby } from './ui/Lobby'
import { TournamentScreen } from './ui/Tournament'
import { StartScreen } from './ui/StartScreen'
import { gameZoneTitle, bindGameZoneTitle } from './ui/zoneTitle/gameZoneTitle'
import { GameZoneTitle, ZoneTitleAnnouncer } from './ui/zoneTitle/ZoneTitle'

let resumeAttempted = false

function GameView() {
  const phase = useUi((s) => s.phase)
  const tournament = useUi((s) => s.tournament !== null)
  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-sky-200" data-testid="game">
      <GameScene />
      {/* TEZUKA ZONE title (D5): under the HUD, never taking input. */}
      <GameZoneTitle />
      <Hud />
      {tournament ? <TournamentScreen /> : (phase === 'waiting' || phase === 'lobby') && <Lobby />}
    </div>
  )
}

export function App() {
  const screen = useUi((s) => s.screen)

  useEffect(() => {
    // After a refresh, try to reclaim our seat (guarded against StrictMode double-run).
    if (resumeAttempted) return
    resumeAttempted = true
    void resumeSavedSession()
  }, [])

  // The TEZUKA ZONE title listens from the start, so a game's first event is never missed.
  useEffect(() => bindGameZoneTitle(), [])

  return (
    <>
      {screen === 'game' ? <GameView /> : <StartScreen />}
      <ZoneTitleAnnouncer title={gameZoneTitle} />
    </>
  )
}
