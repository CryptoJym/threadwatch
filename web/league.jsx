import { useState, useEffect } from 'react'
import {
  Trophy,
  ArrowRight,
  ArrowUpRight,
  Lightning,
  Fire,
  Check,
  Info,
  Sparkle,
  CaretRight,
  Medal,
  Mountains,
  FlagCheckered,
  Question,
  Globe,
  Lock,
  Plus,
  UsersThree,
  Copy,
  ArrowsClockwise,
} from '@phosphor-icons/react'
import { avatar, skins, race, perDay, nextTarget } from './levels.mjs'
import { dateLabel, timeLabel, zoneShort, format, ago } from './model.mjs'

const stamp = (day) => dateLabel(day, { month: 'short', day: 'numeric' })
const projectName = (key) =>
  ({
    'anomalyco/opencode': 'OpenCode',
    'Kilo-Org/kilocode': 'Kilo Code',
    'cline/cline': 'Cline',
    'zed-industries/zed': 'Zed',
    'QwenLM/qwen-code': 'Qwen Code',
    'google-gemini/gemini-cli': 'Gemini CLI',
    'openai/codex': 'Codex',
  })[key] || key
const variant = (scope) => (scope === 'public' ? 'Public only' : 'Including private GitHub')
const themes = ['Alpine', 'Emerald', 'Cobalt', 'Summit']

export function playerName(player, fallbackLogin = '') {
  return player?.name || (player?.login ? '@' + player.login : fallbackLogin ? '@' + fallbackLogin : 'Builder')
}

function initialsOf(name) {
  const parts = String(name || 'TW')
    .replace(/^@/, '')
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return (parts[0] || 'TW').slice(0, 2).toUpperCase()
}

function chosen() {
  try {
    const i = Number(localStorage.getItem('tw.theme'))
    return themes[i] ? i : 0
  } catch {
    return 0
  }
}

function useTheme() {
  const [value, set] = useState(chosen)
  useEffect(() => {
    const change = (e) => set(e.detail?.theme ?? chosen())
    window.addEventListener('tw-theme', change)
    window.addEventListener('storage', change)
    return () => {
      window.removeEventListener('tw-theme', change)
      window.removeEventListener('storage', change)
    }
  }, [])
  return value
}

export function Portrait({ stage, className = '', picture, player }) {
  const selected = useTheme()
  const tile = picture ?? selected
  const label = playerName(player)
  const avatarUrl = player?.avatar && picture === undefined ? player.avatar : ''
  return (
    <span
      className={'portrait tile' + tile + ' tier' + stage + ' ' + className}
      role="img"
      aria-label={label + ' · ' + themes[tile] + ' · ' + skins[stage][0]}
    >
      {avatarUrl ? (
        <img src={avatarUrl} alt="" loading="lazy" />
      ) : (
        <span className="initials">{initialsOf(label)}</span>
      )}
    </span>
  )
}

function Meter({ player }) {
  const { level, remaining, progress } = avatar(player)
  return (
    <div className="levelMeter">
      <div
        role="progressbar"
        aria-label={'Level ' + level}
        aria-valuenow={Math.round(progress)}
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <span style={{ width: progress + '%' }} />
      </div>
      <small>
        {format(remaining)} XP to level {level + 1}
      </small>
    </div>
  )
}

export function PlayerDock({ doc, onLeague, onInfo, xp }) {
  const { player, league } = doc
  const { stage, level, title } = avatar(player)
  const me = league && race(league, 'public').me
  const name = playerName(player, me?.login)
  return (
    <div className="playerDock">
      <button className="miniProfile" onClick={onLeague} aria-label="Open league and profile">
        <div className="emblem">
          <Portrait stage={stage} player={player} />
          <span>LV {level}</span>
        </div>
        <div className="miniBio">
          <div className="sparkText">
            <Mountains weight="fill" />
            {title}
          </div>
          <b>{name}</b>
          <Meter player={player} />
        </div>
      </button>
      <div className="miniBase">
        <button onClick={onInfo} aria-label="How daily XP works">
          <Lightning weight="fill" /> {format(xp)} XP <Info />
        </button>
        <button onClick={onLeague}>
          <Trophy weight="fill" />
          {me ? 'Public #' + me.rank + ' / ' + league.boards.public.length : 'League'}
          <ArrowRight />
        </button>
      </div>
    </div>
  )
}

export function LevelUp({ doc, live, onLeague }) {
  const level = doc.player?.level
  const [notice, set] = useState(null)
  useEffect(() => {
    if (!level || !live) return
    try {
      const last = Number(localStorage.getItem('tw.avatar.level'))
      if (last && level > last) set(level)
      if (level > last) localStorage.setItem('tw.avatar.level', level)
    } catch {}
  }, [level, live])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => set(null), 9000)
    return () => clearTimeout(t)
  }, [notice])
  return notice && live ? (
    <button
      className="levelUp"
      role="status"
      onClick={() => {
        set(null)
        onLeague()
      }}
    >
      <Portrait stage={avatar(doc.player).stage} player={doc.player} />
      <span>
        <b>Level {notice} reached</b>
        <small>
          {skins.find((s) => s[1] === notice)?.[0]
            ? avatar(doc.player).title + ' unlocked'
            : 'See your progress'}
        </small>
      </span>
      <ArrowRight />
    </button>
  ) : null
}

function Hero({ player, info }) {
  const { stage, level, title } = avatar(player)
  const selected = useTheme()
  const name = playerName(player)
  function pick(theme) {
    try {
      localStorage.setItem('tw.theme', String(theme))
    } catch {}
    window.dispatchEvent(new CustomEvent('tw-theme', { detail: { theme } }))
  }
  return (
    <section className={'expedition terrain' + stage}>
      <Portrait stage={stage} className="poster" player={player} />
      <div className="expeditionBody">
        <div className="missionLabel">
          <Mountains weight="fill" />
          Level {level} <span>·</span> {title}
        </div>
        <h2>{name}</h2>
        <button className="accountXP" onClick={info}>
          <Lightning weight="fill" />
          {format(player.xp)} XP <Info />
          <span />
          <Fire weight="fill" />
          {player.streak}-day streak
        </button>
        <Meter player={player} />
        <div className="kitList" role="group" aria-label="Crest theme on this device">
          {themes.map((label, i) => (
            <button
              key={label}
              onClick={() => pick(i)}
              aria-pressed={selected === i}
              aria-label={'Use crest theme · ' + label}
              title={label}
            >
              <Portrait stage={stage} picture={i} player={player} />
              {selected === i && <Check weight="bold" />}
            </button>
          ))}
        </div>
        <span className="nextSkin">Choose a crest style for this browser</span>
      </div>
    </section>
  )
}

function Switch({ scope, change, hasFull }) {
  if (!hasFull) return null
  return (
    <div className="leagueSwitch" aria-label="GitHub activity included">
      {['public', 'full'].map((k) => (
        <button key={k} aria-pressed={k === scope} onClick={() => change(k)}>
          {k === 'full' ? 'Add private GitHub' : 'Public only'}
        </button>
      ))}
    </div>
  )
}

function RankCard({ data, scope, change, info }) {
  const { me, rows, next } = race(data, scope)
  if (!me) return null
  const hasFull = Boolean(data?.boards?.full?.length)
  return (
    <section className="box rankCard">
      <div className="raceLine">
        <h2>
          <Trophy weight="duotone" />
          Your standing
        </h2>
        <button aria-label="How ranking works" onClick={info}>
          <Question size={20} />
        </button>
      </div>
      <Switch scope={scope} change={change} hasFull={hasFull} />
      <div className="rankNumber">
        <strong>#{me.rank}</strong>
        <span>of {rows.length}</span>
        <em>{me.points.toFixed(1)} pts</em>
      </div>
      <span className="rankDescription">
        {next
          ? 'You trail @' + next.login + ' by ' + (next.points - me.points).toFixed(1) + ' points.'
          : 'You’re setting the pace.'}
      </span>
      <div className="rateGrid">
        {[
          [perDay(me.pr), 'PRs merged / day'],
          [perDay(me.count), 'Commits / day'],
          [me.days + ' / 7', 'Active days'],
        ].map(([v, s]) => (
          <div key={s}>
            <b>{v}</b>
            <small>{s}</small>
          </div>
        ))}
      </div>
      <small>
        {scope === 'full' && hasFull
          ? 'Your private and public totals vs. public peer data.'
          : 'Server-verified public GitHub activity for every builder.'}
      </small>
    </section>
  )
}

function Scorecard({ data, scope, info }) {
  const { me, next, rows } = race(data, scope)
  const { judge } = data
  const target = nextTarget(data, scope)
  const opponent = next || rows.find((r) => !r.me)
  const [picked, select] = useState('')
  const rival = rows.find((r) => r.key === picked) || opponent
  if (!me || !rival) {
    return (
      <section className="box matchup">
        <div className="raceLine">
          <h2>
            <FlagCheckered weight="duotone" />
            Head to head
          </h2>
        </div>
        <p className="rankDescription">Invite another builder to compare PRs, commits, and active days head to head.</p>
      </section>
    )
  }
  return (
    <section className="box matchup">
      <div className="raceLine">
        <h2>
          <FlagCheckered weight="duotone" />
          Head to head
        </h2>
      </div>
      <label className="rivalSelect">
        Compare with
        <select aria-label="Choose a rival" value={rival.key} onChange={(e) => select(e.target.value)}>
          {rows
            .filter((r) => !r.me)
            .map((r) => (
              <option key={r.key} value={r.key}>
                #{r.rank} · @{r.login}
              </option>
            ))}
        </select>
      </label>
      <div className="pairLegend">
        <span>
          <i />
          You
        </span>
        <span>
          <i />@{rival.login}
        </span>
      </div>
      {[
        [me.pr, rival.pr, 'Merged PRs / day'],
        [me.count, rival.count, 'Commits / day'],
        [me.days, rival.days, 'Active days'],
      ].map(([a, b, label], i) => (
        <div className="duel" key={label}>
          <div>
            {label}
            <b>
              {i === 2 ? a : perDay(a)}
              <span> / </span>
              {i === 2 ? b : perDay(b)}
            </b>
          </div>
          {[a, b].map((n, j) => (
            <div className="strip" key={j}>
              <span style={{ width: (100 * n) / Math.max(1, a, b) + '%' }} />
            </div>
          ))}
        </div>
      ))}
      {target && (
        <div className="challenge">
          <b>
            <Trophy weight="fill" />
            Climb to #{target.rank}
          </b>
          <p>
            With {target.count} more merged {target.count === 1 ? 'pull request' : 'pull requests'} in this
            window, you’d reach #{target.rank} if every other count stayed the same.
          </p>
        </div>
      )}
      <div className="advice">
        <h3>
          <Sparkle weight="fill" /> Daily scoring weights
        </h3>
        <p>Each measure earns points for the share of this group you outpace. Ties earn half credit.</p>
        {['Merged PRs', 'Commit contributions', 'Active days'].map((v, i) => (
          <div className="award" key={v}>
            <span>{v}</span>
            <b>{[judge.merges, judge.commits, judge.days][i]}%</b>
          </div>
        ))}
        <button className="textButton" onClick={info}>
          See reasoning and sources <ArrowRight />
        </button>
      </div>
    </section>
  )
}

function Ladder({ data, scope, stage, player, inspect }) {
  const { rows, me } = race(data, scope)
  const [all, set] = useState(false)
  const [query, search] = useState('')
  const name = playerName(player, me?.login)
  const center = rows.indexOf(me)
  const reduced = rows.filter((r, i) => i < 3 || Math.abs(i - center) <= 2)
  const list = query
    ? rows.filter((r) =>
        (r.login + ' ' + (r.me ? name : r.origins.map((o) => projectName(o.project)).join(' ')))
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
    : all
      ? rows
      : reduced
  return (
    <section className="box ladder">
      <div className="raceLine">
        <h2>
          Leaderboard <span className="count">{rows.length}</span>
        </h2>
        <input
          type="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="Find a builder"
          aria-label="Find a builder"
        />
      </div>
      <div className="ladderGrid tableTitle">
        <span>Rank</span>
        <span>Builder</span>
        <span>PRs / day</span>
        <span>Commits / day</span>
        <span>Score</span>
        <span />
      </div>
      {list.map((r, i) => (
        <div key={r.key}>
          {!query && !all && i > 0 && rows.indexOf(r) - rows.indexOf(list[i - 1]) > 1 && (
            <button className="ellipsis" aria-label="Reveal intervening ranks" onClick={() => set(true)}>
              ···
            </button>
          )}
          <button className={'ladderGrid competitor' + (r.me ? ' myself' : '')} onClick={() => inspect(r)}>
            <span className={'place position' + r.rank}>
              {r.rank <= 3 ? <Medal weight="fill" /> : null}
              {r.rank}
            </span>
            <span className="rivalName">
              {r.me ? (
                <Portrait stage={stage} player={player} />
              ) : (
                <span className="monogram">{r.login.slice(0, 2).toUpperCase()}</span>
              )}
              <span>
                <b>
                  {r.me ? name : r.display_name || r.login}
                  {r.coop && (
                    <span className="coopBadge" title="Opt-in collector telemetry (aggregate only)">
                      {format(r.coop.work_xp || 0)} XP · {r.coop.streak || 0}d
                    </span>
                  )}
                </b>
                <small>
                  {r.me
                    ? 'You · ' + (scope === 'full' ? 'All repos' : 'Public')
                    : r.member || r.is_member
                      ? 'Joined builder · @' + r.login
                      : r.origins.map((o) => projectName(o.project)).join(' · ') || '@' + r.login}
                </small>
              </span>
            </span>
            <span>{perDay(r.pr)}</span>
            <span>{perDay(r.count)}</span>
            <b>{r.points.toFixed(1)}</b>
            <CaretRight />
          </button>
        </div>
      ))}
      {!list.length && <p className="empty">No matching builders</p>}
      {!query && (
        <button className="expandList" onClick={() => set(!all)}>
          {all ? 'Show leaders and nearby ranks' : 'Show all ' + rows.length + ' builders'}
        </button>
      )}
    </section>
  )
}

export function League({
  doc,
  inspect,
  info,
  onXP,
  live,
  multiUser = false,
  leagues = [],
  activeLeague = null,
  activeStandings = null,
  cohort = 'all',
  onSelectLeague,
  onChangeCohort,
  onOpenRoomModal,
  onToggleCoop,
  onRotateInvite,
  onRefreshLeague,
  rotatedInviteCode = '',
}) {
  const [scope, set] = useState('public')
  const [copied, setCopied] = useState(false)
  const data = activeStandings || doc.league
  if (!doc.player) return <section className="box empty">This date predates avatar tracking.</section>
  const effectiveScope = scope === 'full' && !data?.boards?.full?.length ? 'public' : scope
  const isInvite = activeLeague?.visibility === 'invite'
  const copyCode = async () => {
    if (!rotatedInviteCode) return
    try {
      await navigator.clipboard.writeText(rotatedInviteCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }
  return (
    <div className="leaguePage">
      {multiUser && leagues.length > 0 && (
        <>
          <div className="leagueRoomBar">
            <div className="roomTabs" role="tablist" aria-label="Competitive leagues">
              {leagues.map((lg) => (
                <button
                  key={lg.id}
                  className="roomTab"
                  aria-pressed={activeLeague?.id === lg.id}
                  onClick={() => onSelectLeague?.(lg.id)}
                >
                  {lg.visibility === 'invite' ? <Lock size={15} /> : <Globe size={15} />}
                  {lg.name}
                  {lg.member_count ? <span className="count">{lg.member_count}</span> : null}
                </button>
              ))}
            </div>
            <div className="roomActions">
              <button className="outline" onClick={() => onOpenRoomModal?.('join')}>
                <UsersThree size={16} /> Join room
              </button>
              <button className="primary" onClick={() => onOpenRoomModal?.('create')}>
                <Plus size={16} weight="bold" /> Create room
              </button>
            </div>
          </div>
          {activeLeague && (
            <div className="roomBanner">
              <div className="roomBannerMeta">
                <b>{activeLeague.name}</b>
                <span className="badge">
                  {activeLeague.visibility === 'global'
                    ? 'Global · Verified GitHub'
                    : activeLeague.visibility === 'invite'
                      ? 'Invite-only room'
                      : 'Public room'}
                </span>
                {(activeLeague.include_reference_cohort === 1 || activeLeague.has_reference_cohort) && (
                  <div className="impactFilterGroup" role="group" aria-label="Leaderboard cohort">
                    {[
                      ['all', 'All (+ reference)'],
                      ['joined', 'Joined builders'],
                    ].map(([val, lbl]) => (
                      <button
                        key={val}
                        aria-pressed={cohort === val}
                        onClick={() => onChangeCohort?.(val)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="roomBannerControls">
                {isInvite && (
                  <label className="coopToggle">
                    <input
                      type="checkbox"
                      checked={Boolean(activeLeague.share_coop_stats)}
                      onChange={(e) => onToggleCoop?.(activeLeague.id, e.target.checked)}
                    />
                    Share aggregate XP &amp; streak (opt-in)
                  </label>
                )}
                {isInvite && (activeLeague.role === 'owner' || activeLeague.is_owner) && (
                  <button className="textButton" onClick={() => onRotateInvite?.(activeLeague.id)}>
                    Rotate invite code
                  </button>
                )}
                {onRefreshLeague && (
                  <button className="textButton" onClick={() => onRefreshLeague(activeLeague.id)}>
                    <ArrowsClockwise size={14} /> Refresh
                  </button>
                )}
              </div>
              {rotatedInviteCode && isInvite && (
                <div className="inviteCodeBox" style={{ width: '100%' }}>
                  <span>Invite code (shown once): {rotatedInviteCode}</span>
                  <button className="outline" onClick={copyCode}>
                    <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
      <div className="leagueTop">
        <Hero player={doc.player} info={onXP} />
        {data ? (
          <RankCard data={data} scope={effectiveScope} change={set} info={info} />
        ) : (
          <section className="box missingRank">
            <Trophy size={32} />
            <h2>{live ? 'Preparing today’s standings' : 'No standings for this date'}</h2>
            <p>
              {live
                ? 'Checking the latest GitHub activity. Your work XP is up to date.'
                : 'This day has work XP but no recorded competition. Pick a more recent day to compare accounts.'}
            </p>
          </section>
        )}
      </div>
      <a href="/threads/impact/" className="impactLink">
        <span className="impactMark">
          <Mountains weight="duotone" size={24} />
        </span>
        <span>
          <b>How does your work compare?</b>
          <small>12 full weeks of peer results, private GitHub activity and local commit verification</small>
        </span>
        <strong>Open comparison</strong>
        <ArrowRight size={19} weight="bold" />
      </a>
      {data && (
        <>
          <div className="period">
            <span>
              <b>
                {stamp(data.dates[0])} – {stamp(data.dates[data.dates.length - 1])}
              </b>{' '}
              · {data.dates.length} {data.dates.length === 1 ? 'day' : 'days'} · {variant(effectiveScope)}
            </span>
            <span>
              {live && Date.now() / 1000 - data.asof > 5400 ? 'Update delayed · ' : ''}
              {live
                ? 'Updated ' + ago(data.asof).toLowerCase()
                : 'Recorded at ' + timeLabel(data.asof) + ' ' + zoneShort(data.asof)}
            </span>
          </div>
          <div className="leagueBody">
            <Ladder
              data={data}
              scope={effectiveScope}
              player={doc.player}
              inspect={inspect}
              stage={avatar(doc.player).stage}
            />
            <Scorecard data={data} scope={effectiveScope} info={info} />
          </div>
        </>
      )}
    </div>
  )
}

export function Method({ data }) {
  const { judge } = data
  const period = data.period || {
    start: data.dates?.[0],
    end: data.dates?.[data.dates.length - 1],
    projects: [],
  }
  const endStamp = data.dates?.length ? stamp(data.dates[data.dates.length - 1]) : ''
  return (
    <div className="method">
      <div className="eyebrow">
        <Sparkle weight="fill" />
        Daily Weight Judge
      </div>
      <h2>How you rank</h2>
      <p>
        This is a comparison with {Math.max(0, (data.boards?.public?.length || 1) - 1)} accounts on this board.
        It measures visible public GitHub activity. Code quality, business impact and work outside GitHub are outside
        the ranking.
      </p>
      <h3>How the daily weights were chosen</h3>
      <p>
        Once per day an anonymized judge sees public counts from the comparison group (without handles) and chooses
        one scoring mix for everyone. Its explanation below reflects the first reading of the day.
      </p>
      {judge && <blockquote>{judge.why}</blockquote>}
      {judge && (
        <p>
          Merged pull requests account for {judge.merges}% of the score, commits for {judge.commits}% and
          consistency for {judge.days}%. For each measure, every lower account earns one win and every tie earns
          half. Divide each win total by the number of opponents, then apply its weight. Higher scores rank first.
          Equal scores share a place. An account with no activity earns zero.
        </p>
      )}
      <p>
        We use seven GitHub dates ending {endStamp}, including the partial final date while it’s in
        progress. Rates use seven calendar days. A date with a commit contribution or a merged pull request is
        active. The two measures can overlap and never get added as individual tasks.
      </p>
      {period.projects?.length > 0 && (
        <>
          <h3>Who’s on the board</h3>
          <p>
            Up to five accounts per project, selected by authored PRs merged from {stamp(period.start)} through{' '}
            {stamp(period.end)}. Ties break alphabetically. We skip GitHub bots and common automation names, then
            combine duplicate accounts. These project links show the underlying searches.
          </p>
          {period.projects.map(({ repo }) => {
            const n = Object.values(data.rows || {}).filter((r) => (r.origins || []).some((o) => o.project === repo)).length
            const terms = 'repo:' + repo + ' is:pr is:merged merged:' + period.start + '..' + period.end
            return (
              <a
                className="sourceLink"
                key={repo}
                href={'https://github.com/search?type=pullrequests&q=' + encodeURIComponent(terms)}
                target="_blank"
                rel="noreferrer"
              >
                {projectName(repo)} <small>{n ? n + ' accounts' : 'No eligible authors'}</small>
                <ArrowUpRight />
              </a>
            )
          })}
        </>
      )}
      <p>
        Standings cover all repositories. Public GitHub contributions and authored PRs determine the official
        score and XP bonus. The private comparison adds your private merged PRs and non-merge commits on default
        branches, grouped by author date. Other accounts’ private work is unknown. Activity may include teams
        and automation, and GitHub can take time to record it.
      </p>
      <a
        className="sourceLink"
        href="https://docs.github.com/en/search-github/searching-on-github/searching-commits"
        target="_blank"
        rel="noreferrer"
      >
        Private commit search <ArrowUpRight />
      </a>
      <a
        className="sourceLink"
        href="https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference"
        target="_blank"
        rel="noreferrer"
      >
        How GitHub counts contributions <ArrowUpRight />
      </a>
    </div>
  )
}

export function Rival({ data, row, player }) {
  const [key, choose] = useState('merges')
  const max = Math.max(1, ...row[key])
  const url = 'https://github.com/' + encodeURIComponent(row.login)
  return (
    <div className="method">
      <div className="eyebrow">
        <Medal weight="fill" />
        Rank #{row.rank} · {row.points.toFixed(1)} points
      </div>
      <h2>{row.me ? playerName(player, row.login) : '@' + row.login}</h2>
      <p>
        {row.me
          ? variant(row.key)
          : row.origins
              .map((o) => o.merges + ' merged in ' + projectName(o.project) + ' during selection')
              .join(' · ')}
        . Activity below covers {stamp(data.dates[0])} through {stamp(data.dates[data.dates.length - 1])}.
      </p>
      <div className="leagueSwitch">
        {['merges', 'commits'].map((k) => (
          <button key={k} aria-pressed={key === k} onClick={() => choose(k)}>
            {k === 'merges' ? 'Merged PRs' : 'Commits'}
          </button>
        ))}
      </div>
      <div className="weekdayChart">
        {data.dates.map((day, i) => (
          <div key={day} title={stamp(day)}>
            <b>{row[key][i]}</b>
            <span style={{ height: (82 * row[key][i]) / max + 'px' }} />
            <small>{dateLabel(day, { weekday: 'short' })}</small>
          </div>
        ))}
      </div>
      <div className="rulelist">
        {[
          [row.pr, 'Merged pull requests'],
          [row.count, 'Commit contributions'],
          [row.days, 'Active days'],
        ].map(([val, label]) => (
          <div key={label}>
            <span>{label}</span>
            <b>{format(val)}</b>
          </div>
        ))}
      </div>
      <a className="sourceLink" href={url} target="_blank" rel="noreferrer">
        GitHub profile <ArrowUpRight />
      </a>
      <a
        className="sourceLink"
        href={
          'https://github.com/search?type=pullrequests&q=' +
          encodeURIComponent(
            'is:pr is:merged author:' +
              row.login +
              (row.key === 'full' ? '' : ' is:public') +
              ' merged:' +
              data.dates[0] +
              '..' +
              data.dates[data.dates.length - 1],
          )
        }
        target="_blank"
        rel="noreferrer"
      >
        See merged pull requests <ArrowUpRight />
      </a>
    </div>
  )
}
