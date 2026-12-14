import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import {
  ArrowLeft,
  ArrowDown,
  ArrowUpRight,
  CheckCircle,
  DownloadSimple,
  CaretDown,
  GitMerge,
  Desktop,
  LockKey,
  Printer,
  Info,
  CircleHalf,
} from '@phosphor-icons/react'
import {
  comparePeriod,
  group,
  n,
  measures,
  period,
  short,
  searchHref,
  exportCsv,
  highCutoff,
} from './impact.mjs'

const board = '/threads/'
const Offline = document.getElementById('savedReport')
function Ext({ href, children }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children} <ArrowUpRight weight="bold" aria-hidden="true" />
    </a>
  )
}
function save(data) {
  const url = URL.createObjectURL(new Blob([exportCsv(data)], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'Threadwatch-comparison-' + data.spans[0].end + '.csv'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
function Header({ data }) {
  return (
    <header>
      <div className="shell top">
        <a className="back" href={board + '#league'}>
          <ArrowLeft weight="bold" /> Builder league
        </a>
        <div className="tools">
          <span>
            <LockKey weight="fill" /> Private review
          </span>
          {data && (
            <>
              <button onClick={() => save(data)} aria-label="Download comparison CSV">
                <DownloadSimple weight="bold" /> CSV
              </button>
              <button onClick={() => window.print()} aria-label="Print or save PDF">
                <Printer weight="bold" /> <span>Print</span>
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  )
}
function Standing({ c, label, sub }) {
  return (
    <div>
      <span>{label}</span>
      <div className="big">
        <small>#</small>
        {c.rank}
        <em> / {c.n + 1}</em>
      </div>
      <p>{sub}</p>
    </div>
  )
}
function Lead({ data }) {
  const full = data.spans[0],
    broad = comparePeriod(data, 0, false, false, 'pr'),
    high = comparePeriod(data, 0, true, false, 'pr')
  const mine = data.owner.all[0],
    pub = data.owner.public[0]
  const volume = comparePeriod(data, 0, false, true, 'pr')
  const production = data.releases?.[0]?.spans?.[0]
  const primarySite = data.releases?.[0]?.site || 'Primary service'
  const ownerName = data.owner?.name || '@' + data.owner.login
  const verdict = broad.value > broad.median ? 'above' : 'at or below'
  return (
    <>
      <div className="title">
        <div>
          <div className="eye">Threadwatch &nbsp; / &nbsp; {ownerName}</div>
          <h1>How your work compares</h1>
        </div>
        <div className="asof">
          <b>
            {period(full)}, {full.end.slice(0, 4)}
          </b>
          <span>12 complete weeks · Fixed snapshot</span>
        </div>
      </div>
      <section className="lead">
        <div className="conclusion">
          <div className="eye">Overall assessment</div>
          <h2>
            {broad.value > broad.median && high.value < high.median
              ? 'Fast releases. Limited evidence of outside validation.'
              : 'Public delivery and private output tell different stories.'}
          </h2>
          {production && (
            <p>
              {primarySite} reached production in a median of {elapsed(production.medianSeconds)} after a commit. Of{' '}
              {n(production.authored)} successful revisions under your account, {n(production.noPR)} had no linked
              merged pull request.
            </p>
          )}
          <p>
            Your {n(pub.pr)} public merges were {verdict} the peer median of {n(broad.median)}. The busiest
            group’s median was {n(high.median)}. Your {n(mine.pr)} public and private merges exceed all but{' '}
            {volume.ahead} public totals. Peer private work and comparable customer outcomes are unknown.
          </p>
        </div>
        <div className="standings">
          <Standing
            c={broad}
            label="Public merges"
            sub={n(pub.pr) + ' across ' + n(pub.repos) + ' repositories'}
          />
          <Standing c={high} label="Busiest group" sub={n(high.n) + ' peers and you'} />
          <div>
            <span>Work days</span>
            <div className="big">
              {full.local.corroborated}
              <em> / {full.length}</em>
            </div>
            <p>Backed by multiple sources</p>
          </div>
        </div>
      </section>
      <nav className="jump">
        <a href="#comparison">
          Peer results <ArrowDown />
        </a>
        <a href="#production">
          Production <ArrowDown />
        </a>
        <a href="#local">
          Local evidence <ArrowDown />
        </a>
        <a href="#value">
          Value assessment <ArrowDown />
        </a>
        <a href="#method">
          Sources <ArrowDown />
        </a>
      </nav>
    </>
  )
}
function Band({ c }) {
  return (
    <div className="band" aria-hidden="true">
      {Array.from({ length: c.n + 1 }, (_, i) => (
        <i
          key={i}
          className={i === c.ahead ? 'here' : i < c.ahead ? 'before' : i <= c.ahead + c.tied ? 'same' : ''}
        />
      ))}
    </div>
  )
}
function Field({ stat, label, hint, expanded, chosen, open }) {
  const c = stat
  return (
    <div className={'field' + (chosen ? ' current' : '')}>
      <button
        onClick={open}
        aria-expanded={chosen}
        className="line"
        title={'See accounts by ' + label.toLowerCase()}
      >
        <span className="metric">
          <CaretDown weight="bold" />
          {label}
        </span>
        <span className="mine">
          <small>You</small>
          {n(c.value)}
        </span>
        <span>
          <small>Median</small>
          {n(c.median)}
        </span>
        <span>
          <small>75th pct.</small>
          {n(c.top)}
        </span>
        <span>
          <small>Highest</small>
          {n(c.best)}
        </span>
        <span className="position">
          <b>{expanded ? c.ahead + ' higher' : (c.tied ? 'T' : '') + '#' + c.rank + ' / ' + (c.n + 1)}</b>
          <Band c={c} />
        </span>
      </button>
      {chosen && (
        <div className="insight">
          <p>{hint}</p>
          <b>
            {c.ahead} higher · {c.tied} tied with you · {c.below} lower
          </b>
        </div>
      )}
    </div>
  )
}
function Roster({ data, peers, index, expanded, field }) {
  const curr = measures.find(([name]) => name === field)
  const span = data.spans[index]
  const p = peers
    .map((a) => ({ ...a, m: a.public[index] }))
    .sort((a, b) => b.m[field] - a.m[field] || a.login.localeCompare(b.login))
  return (
    <div className="roster">
      <div className="rosterIntro">
        <b>
          {curr[1]} · {period(span)}
        </b>
        <p>
          Selection project and public total. Open an account’s GitHub results to check the underlying pull
          requests.
        </p>
      </div>
      <div className="account owner">
        <span>You</span>
        <Ext href={searchHref(data.owner.login, span, field === 'help', expanded)}>
          {data.owner.name || '@' + data.owner.login}
        </Ext>
        <span>{expanded ? 'All your GitHub' : 'Public GitHub'}</span>
        <b>{n(data.owner[expanded ? 'all' : 'public'][index][field])}</b>
      </div>
      {p.map((a, i) => (
        <div className="account" key={a.login}>
          <span>{p.findIndex((x) => x.m[field] === a.m[field]) + 1}</span>
          <Ext
            href={
              field === 'commits' || field === 'active'
                ? 'https://github.com/' + a.login
                : searchHref(a.login, span, field === 'help')
            }
          >
            {a.login}
          </Ext>
          <span>{a.origins.map((o) => o[0]).join(' · ')}</span>
          <b>{n(a.m[field])}</b>
        </div>
      ))}
    </div>
  )
}
function Compare({ data, index, setIndex }) {
  const [strict, change] = useState(false),
    [expanded, include] = useState(false),
    [field, toggle] = useState('')
  const span = data.spans[index]
  const peers = group(data, strict)
  const peak = comparePeriod(data, index, strict, false, 'peak')
  const mine = data.owner[expanded ? 'all' : 'public'][index]
  const count = group(data, true).length
  return (
    <section className="section" id="comparison">
      <div className="sectionHead">
        <div>
          <span className="eye">01 / Matched measures</span>
          <h2>Peer results</h2>
        </div>
        <label className="select">
          Period{' '}
          <select aria-label="Comparison period" value={index} onChange={(e) => setIndex(+e.target.value)}>
            {data.spans.map((s, i) => (
              <option key={i} value={i}>
                {i === 0 ? '12 weeks · ' : i === 3 ? 'Last 4 · ' : '4 weeks · '}
                {period(s)}
              </option>
            ))}
          </select>
          <CaretDown weight="bold" />
        </label>
      </div>
      <div className="compareBox">
        <div className="filters">
          <div role="group" aria-label="Comparison accounts">
            <button aria-pressed={!strict} onClick={() => change(false)}>
              All {data.peers.length} peers
            </button>
            <button aria-pressed={strict} onClick={() => change(true)}>
              Busiest {count}
            </button>
          </div>
          <div role="group" aria-label="Repository visibility">
            <button aria-pressed={!expanded} onClick={() => include(false)}>
              Public on both sides
            </button>
            <button aria-pressed={expanded} onClick={() => include(true)}>
              Add my private GitHub
            </button>
          </div>
        </div>
        <p className={'explain' + (expanded ? ' caveat' : '')} aria-live="polite">
          <Info weight="fill" size={17} />
          <span>
            {expanded
              ? 'Only your side includes private repositories. The last column counts peers whose public totals exceed yours. A fair rank requires the same visibility.'
              : strict
                ? 'These accounts had at least ' +
                  highCutoff +
                  ' public merges in one selection project during the prior four weeks. T means a shared place.'
                : 'Same public data for everyone. The group was selected before this period from seven AI coding projects. T means a shared place.'}
          </span>
        </p>
        <div className="line traits">
          <span>Measure</span>
          <span>You</span>
          <span>Median</span>
          <span>75th pct.</span>
          <span>Highest</span>
          <span>{expanded ? 'Public peers' : 'Your place'}</span>
        </div>
        {measures.map(([k, label, hint]) => (
          <div key={k}>
            <Field
              stat={comparePeriod(data, index, strict, expanded, k)}
              label={label}
              hint={hint}
              expanded={expanded}
              chosen={field === k}
              open={() => toggle(field === k ? '' : k)}
            />
            {field === k && <Roster {...{ data, peers, index, expanded, field }} />}
          </div>
        ))}
        <div className="guide">
          <span>
            <CaretDown weight="bold" /> Expand a measure to see the accounts
          </span>
          <span>
            <i /> You · Higher totals on the left
          </span>
        </div>
      </div>
      <div className="readout">
        <div>
          <GitMerge weight="duotone" />
          <div>
            <h3>Check for bursts</h3>
            <p>
              The largest day in this group had {n(peak.best)} merges on one account. Your largest day had{' '}
              {n(mine.peak)}. Counting each day once limits the effect of splitting or automating changes.
            </p>
          </div>
        </div>
        <div>
          <CircleHalf weight="duotone" />
          <div>
            <h3>Check for outside involvement</h3>
            <p>
              {mine.pr === 0
                ? 'No pull requests were merged for this view.'
                : n(mine.self) +
                  ' of your ' +
                  n(mine.pr) +
                  ' changes were self-merged. ' +
                  n(mine.approvals) +
                  ' had a recorded approval from another eligible account.'}{' '}
              Reviews in conversation or a separate system won’t appear here.
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}
function elapsed(seconds) {
  if (seconds == null) return 'Unknown'
  const s = Math.round(seconds)
  return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'
}
function Production({ data, index, setIndex }) {
  if (!data.releases?.length) return null
  const primary = data.releases[0]
  const secondary = data.releases[1]
  const site = primary.spans[index],
    other = secondary?.spans?.[index],
    span = data.spans[index]
  const last = primary.spans[3]
  return (
    <section className="section production" id="production">
      <div className="sectionHead">
        <div>
          <span className="eye">02 / Deployment records</span>
          <h2>What reached production</h2>
        </div>
        <div className="periodControl">
          <span>{period(span)}</span>
          {index !== 0 && <button onClick={() => setIndex(0)}>All 12 weeks</button>}
        </div>
      </div>
      <div className="delivery">
        <div className="shipStats">
          <div>
            <span>{primary.site}</span>
            <strong>{n(site.unique)}</strong>
            <p>Successful revisions on {site.days} dates</p>
          </div>
          <div>
            <span>Local match</span>
            <strong>{n(site.combined)}</strong>
            <p>Under your account and on a local machine</p>
          </div>
          <div>
            <span>No linked merge</span>
            <strong>{n(site.noPR)}</strong>
            <p>Of {site.authored} revisions attributed to you</p>
          </div>
          <div>
            <span>Median lead time</span>
            <strong>{elapsed(site.medianSeconds)}</strong>
            <p>90th percentile · {elapsed(site.p90Seconds)}</p>
          </div>
        </div>
        <div className="releaseNote">
          <div>
            <h3>What a merge count misses</h3>
            <p>
              GitHub returned no merged pull request for {n(site.noPR)} of the {n(site.authored)} successful{' '}
              {primary.site} revisions authored under your account in this period. Across the last four weeks, that was{' '}
              {n(last.noPR)} of {n(last.authored)}. These are direct checks of the deployed commit IDs.
            </p>
            {other && (
              <p>
                Separately, {secondary.site} recorded {n(other.unique)} successful{' '}
                {other.unique === 1 ? 'revision' : 'revisions'}. {n(other.combined)} matched your local history.
                The sites differ in purpose and release cadence.
              </p>
            )}
          </div>
          <div>
            <h3>How the service compares</h3>
            <p>
              {n(site.withinDay)} of {n(site.changes)} changes reached production within a day. {primary.site}{' '}
              recorded multiple releases on {site.multiDays} of {span.length} dates. DORA’s 2024 elite group reported
              lead times under a day and could release multiple times a day on demand.
            </p>
            <p>
              {site.medianSeconds < 86400 ? 'This service meets that lead-time benchmark. ' : ''}We cannot
              verify on-demand capability, the change failure rate or recovery time. The evidence supports a
              speed comparison for one service.
            </p>
          </div>
        </div>
      </div>
      <details>
        <summary>
          Deployment checks and benchmarks <CaretDown />
        </summary>
        <p>
          Of {n(site.attempts)} {primary.site} production attempts, {n(site.success)} reported success in the period.{' '}
          {n(site.failed)} recorded an error or failure without a success. Failed attempts alone do not measure
          how often a live change needed repair. Preview, redirect and secondary service deployments are
          excluded.
        </p>
        <p>
          We matched the exact deployed revision against local Git, its GitHub author and GitHub’s merged pull
          request associations. Missing associations can reflect a direct push or incomplete links. Account
          attribution includes delegated and automated work.
        </p>
        <p>
          For {primary.site}, we walked the Git parents of each successful production revision in order. Each newly
          included non-merge change counted once from its Git commit timestamp to the first reported production
          success. We excluded the pre-period baseline. The interval leaves out work before the commit and can
          be shortened by rebases or squashing.
        </p>
        <div className="projects">
          {data.releases
            .filter((r) => r.repo)
            .map((r) => (
              <Ext key={r.repo} href={'https://github.com/' + r.repo + '/deployments'}>
                {r.site} deployments
              </Ext>
            ))}
          <Ext href="https://docs.github.com/en/rest/deployments/statuses">GitHub deployment statuses</Ext>
          <Ext href="https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit">
            Commit associations
          </Ext>
          <Ext href="https://dora.dev/research/2024/dora-report/2024-dora-accelerate-state-of-devops-report.pdf#page=13">
            DORA 2024 · Performance levels
          </Ext>
        </div>
      </details>
      <Timeline {...{ data, index, setIndex }} />
    </section>
  )
}

function Timeline({ data, index, setIndex }) {
  const spans = data.spans.slice(1),
    all = data.owner.all,
    pub = data.owner.public,
    primary = data.releases[0]
  const columns = [
    ['All GitHub merges', (i) => all[i].pr],
    ['Public merges', (i) => pub[i].pr],
    ['Busiest group median', (i) => comparePeriod(data, i, true, false, 'pr').median],
    [primary.site + ' releases', (i) => primary.spans[i].unique],
    ['Yours with no linked merge', (i) => primary.spans[i].noPR],
    ['GitHub commits', (i) => all[i].commits],
    ['Local Git IDs', (i) => data.spans[i].local.total],
    ['Days with other evidence', (i) => data.spans[i].local.otherDays],
  ]
  return (
    <div className="trend">
      <div className="trendIntro">
        <h3>What changed over 12 weeks</h3>
        <p>
          {Math.round((all[1].pr / Math.max(1, all[0].pr)) * 100)}% of all your merges landed in the first four
          weeks. Successful {primary.site} releases went from {primary.spans[1].unique} in that period to{' '}
          {primary.spans[3].unique} in the last four weeks.
        </p>
        <p>
          Choose a period to update the peer results, deployments and local evidence. Each row uses its own
          scale.
        </p>
      </div>
      <div className="timeline">
        <div className="track dates">
          <span>4-week periods</span>
          {spans.map((s, i) => (
            <button
              key={i}
              aria-pressed={index === i + 1}
              onClick={() => {
                setIndex(i + 1)
                document.getElementById('comparison').scrollIntoView()
              }}
            >
              {short(s.start)} <span>–</span> {short(s.end)}
            </button>
          ))}
        </div>
        {columns.map(([name, get]) => {
          const max = Math.max(1, ...spans.map((s, i) => get(i + 1)))
          return (
            <div className="track" key={name}>
              <span>{name}</span>
              {spans.map((s, i) => (
                <div key={i}>
                  {n(get(i + 1))}
                  <div className="miniBar">
                    <i style={{ width: (100 * get(i + 1)) / max + '%' }} />
                  </div>
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
function Evidence({ data, index, setIndex }) {
  const span = data.spans[index],
    r = span.local
  const parts = [
    ['indexed', 'Also in GitHub’s default-branch search'],
    ['trunk', 'Other IDs on common remote main branches'],
    ['remote', 'Other IDs with a remote-tracking reference'],
    ['localBranch', 'Local branch only in this scan'],
    ['unresolved', 'Unresolved or outside the branch scan'],
  ]
  return (
    <section id="local" className="section">
      <div className="sectionHead">
        <div>
          <div className="eye">03 / Connected machines</div>
          <h2>Local evidence</h2>
        </div>
        <div className="periodControl">
          <span>{period(span)}</span>
          {index !== 0 && <button onClick={() => setIndex(0)}>All 12 weeks</button>}
        </div>
      </div>
      <div className="evidence">
        <div className="machine">
          <h3>
            <Desktop weight="duotone" /> Work across local machines
          </h3>
          <div className="count">
            {n(r.total)} <em>distinct commit IDs</em>
          </div>
          <p>
            {n(r.primary ?? 0)} on the primary machine and {n(r.secondary ?? 0)} on the
            secondary machine, with {n(r.shared)} present on both. Each non-merge commit counts once.
          </p>
          <div className="stack">
            {parts.map(([k, label], i) => (
              <i
                key={k}
                className={'shade' + i}
                style={{ width: (100 * r[k]) / Math.max(1, r.total) + '%' }}
                title={label + ' · ' + n(r[k])}
              />
            ))}
          </div>
          {parts.map(([k, label], i) => (
            <div className="key" key={k}>
              <i className={'shade' + i} />
              <span>{label}</span>
              <b>{n(r[k])}</b>
            </div>
          ))}
        </div>
        <div className="other">
          <h3>
            <CheckCircle weight="duotone" /> Beyond Git
          </h3>
          <div className="count">
            {n(r.otherDays)} <em>of {span.length} days</em>
          </div>
          <p>
            Agent activity, work correspondence or a recorded meeting provided separate evidence. Several
            sources can describe the same day.
          </p>
          {[
            ['Agent inputs', r.inputDays],
            ['Work correspondence', r.correspondenceDays],
            ['Recorded meetings', r.meetingDays],
          ].map(([label, value]) => (
            <div className="otherLine" key={label}>
              <span>{label}</span>
              <b>{value} days</b>
              <div>
                <i style={{ width: (100 * value) / span.length + '%' }} />
              </div>
            </div>
          ))}
          <p className="footnote">
            Agent inputs exclude start receipts. Activity can include automation. We have no equivalent local
            records for peers.
          </p>
        </div>
      </div>
      <details>
        <summary>
          How the local records reconcile <CaretDown />
        </summary>
        <p>
          GitHub search returned {n(r.github)} unique non-merge commit IDs, including {n(r.githubOnly)} absent
          from the local set. {n(r.total - r.indexed)} local IDs were outside that search. A remote-tracking
          reference shows a local record of a remote branch. It can be stale, and an absent reference does not
          prove a change was never pushed.
        </p>
        <p>
          Local branch scans covered {n(r.scanned)} IDs and {n(r.trees)} distinct Git tree hashes. Identical
          trees can follow rebases or repeated changes. Neither a tree nor a commit establishes completion,
          deployment or adoption.
        </p>
        <p>
          The local chart uses configured local author dates, while GitHub contribution totals follow GitHub’s profile
          rules. They cover different records and must never be added together. Changes can be authored by
          agents operating under your account.
        </p>
      </details>
    </section>
  )
}
function Assessment({ data }) {
  const me = data.owner.all[0],
    span = data.spans[0],
    own = data.owner.public[0]
  const outside = comparePeriod(data, 0, false, false, 'outside')
  const help = comparePeriod(data, 0, false, false, 'help')
  const latest = data.owner.all[3]
  return (
    <section id="value" className="section">
      <div className="sectionHead">
        <div>
          <div className="eye">04 / All 12 weeks</div>
          <h2>What the evidence supports</h2>
        </div>
      </div>
      <div className="evaluation">
        <div className="analysis">
          <div>
            <b>Execution</b>
            <p>
              Your account recorded merges across {me.repos} repositories on {me.days} days. In the last four
              weeks, {latest.pr} merges landed in {latest.repos}{' '}
              {latest.repos === 1 ? 'repository' : 'repositories'}. The separate deployment record shows why
              that figure understates your range of work.
            </p>
          </div>
          <div>
            <b>Outside validation</b>
            <p>
              {n(own.outside)} public merges involved another eligible account, against a peer median of{' '}
              {n(outside.median)}. You reviewed {n(me.help)} merged pull requests by others across your
              accessible repositories. The public peer median was {n(help.median)}. Solo work and reviews
              outside GitHub can explain part of the gap.
            </p>
          </div>
          <div>
            <b>Customer value</b>
            <p>
              Deployment and activity records support an operational contribution, while repeat use, measured savings,
              incremental revenue and individual share remain outside automated GitHub metrics.
            </p>
          </div>
        </div>
        <aside>
          <span className="eye">Next four weeks</span>
          <h3>Make the result measurable.</h3>
          <p>
            Pick a live workflow with an owner and a known baseline. Record the change and who accepted it.
            Recheck use seven and 28 days later.
          </p>
          <ul>
            <li>Successful outcomes per 100 eligible requests</li>
            <li>Staff minutes per successful outcome, before and after</li>
            <li>Reopens, rollbacks and operating cost over the same period</li>
          </ul>
          <p>Use the same definitions for peers before drawing a value comparison.</p>
        </aside>
      </div>
    </section>
  )
}
function Method({ data }) {
  const s = data.selection,
    span = data.spans[0]
  return (
    <section className="section methodology" id="method">
      <div className="sectionHead">
        <div>
          <span className="eye">05 / Reproducibility</span>
          <h2>Sources and limits</h2>
        </div>
      </div>
      <details>
        <summary>
          Who qualified and how ranks work <CaretDown />
        </summary>
        <p>
          We selected up to five eligible authors per project by public pull requests merged {period(s)}, before
          the {period(span)} evaluation. Alphabetical order settled selection ties. We combined duplicate
          accounts, excluded the owner, GitHub bot types and common bot names, and retained accounts with zero
          subsequent activity. Some accounts may represent teams or automation.
        </p>
        <p>
          We measured those accounts across all their public repositories. The stricter comparison keeps
          accounts with at least {highCutoff} prior merges in one selection project. We used that cutoff to
          check how much peer selection changes your standing. This sample favors active open-source
          contributors and does not represent all builders or founders.
        </p>
        <p>
          A place is one plus the number of strictly higher accounts. Ties share a place. Peer statistics
          exclude you. The median averages the middle two values for even groups. The 75th percentile uses the
          nearest rank, rounding up. No AI weights, XP or private data affect the public rank.
        </p>
        <div className="projects">
          {s.projects.map((p) => (
            <Ext
              key={p.repo}
              href={
                'https://github.com/search?type=pullrequests&q=' +
                encodeURIComponent(
                  'is:public is:pr is:merged repo:' + p.repo + ' merged:' + s.start + '..' + s.end,
                )
              }
            >
              {p.repo} · {n(p.eligible)} eligible authors
            </Ext>
          ))}
        </div>
      </details>
      <details>
        <summary>
          What GitHub and local machines can verify <CaretDown />
        </summary>
        <p>
          Pull requests are grouped by UTC merge date. Commit contributions use GitHub’s profile dates. A
          current approval from a different eligible account must have been submitted by merge time. A merge by
          another eligible account also counts, once per pull request. These signals do not establish review
          quality. We checked up to eight approved reviews per record and checked truncated records for
          coverage.
        </p>
        <p>
          Reviews for others count unique merged pull requests returned by GitHub’s reviewed-by search,
          excluding the author. The merge must fall within the period. The review itself may fall outside it.
          GitHub indexes, permissions, repository visibility and profile attribution can change.
        </p>
        <p>
          Local machine scans looked for matching author emails in local non-merge Git history. A
          remote main branch means a cached HEAD, main, master, trunk or production reference. Unavailable,
          deleted or unsynced work can be missing. Local records stay out of peer ranks because equivalent peer
          records are unavailable.
        </p>
        <div className="projects">
          <Ext href={searchHref(data.owner.login, span)}>Your public merges</Ext>
          <Ext href={searchHref(data.owner.login, span, false, true)}>Your accessible merges</Ext>
          <Ext href="https://docs.github.com/en/search-github/searching-on-github/searching-commits">
            GitHub commit search
          </Ext>
          <Ext href="https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests">
            GitHub pull request search
          </Ext>
          <Ext href="https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference">
            GitHub contribution criteria
          </Ext>
        </div>
      </details>
      <details>
        <summary>
          Why there’s no industry value score <CaretDown />
        </summary>
        <p>
          The SPACE framework treats productivity as multidimensional. DORA’s delivery measures belong in the
          context of a service and its team. Neither converts personal activity into a dollar value or a
          worldwide percentile. Comparable customer outcomes, resources, product maturity and individual
          responsibility would be needed for that judgment.
        </p>
        <div className="projects">
          <Ext href="https://www.microsoft.com/en-us/research/publication/the-space-of-developer-productivity-theres-more-to-it-than-you-think/">
            SPACE research
          </Ext>
          <Ext href="https://dora.dev/guides/dora-metrics/">DORA delivery metrics</Ext>
        </div>
      </details>
    </section>
  )
}
function Report({ data }) {
  const [index, setIndex] = useState(0)
  return (
    <>
      <Header data={data} />
      <main className="shell">
        <Lead data={data} />
        <Compare {...{ data, index, setIndex }} />
        <Production {...{ data, index, setIndex }} />
        <Evidence {...{ data, index, setIndex }} />
        <Assessment data={data} />
        <Method data={data} />
        <footer>
          <span>
            {data.owner.name || '@' + data.owner.login} · Private snapshot through {short(data.spans[0].end)},{' '}
            {data.spans[0].end.slice(0, 4)}
          </span>
          <a href={board + '#history'}>
            Open work history <ArrowUpRight weight="bold" />
          </a>
        </footer>
      </main>
    </>
  )
}
async function load() {
  if (Offline) return JSON.parse(Offline.textContent)
  let multiuser = false
  try {
    const hz = await fetch('/healthz', { cache: 'no-store' })
    if (hz.ok) multiuser = Boolean((await hz.json())?.multiuser)
  } catch {}
  const response = await fetch(multiuser ? '/api/v1/board/impact' : '/api/threads/impact', { cache: 'no-store' })
  if (!response.ok) throw new Error('Snapshot unavailable')
  return response.json()
}
const root = createRoot(document.getElementById('root'))
root.render(
  <>
    <Header />
    <main className="shell status" role="status">
      Opening your comparison…
    </main>
  </>,
)
load()
  .then((data) => {
    if (
      data.schema !== 1 ||
      data.spans?.length !== 4 ||
      !data.owner ||
      !Array.isArray(data.releases) ||
      !group(data, true).length
    )
      throw new Error('Missing snapshot')
    root.render(<Report data={data} />)
  })
  .catch(() =>
    root.render(
      <>
        <Header />
        <main className="shell status">
          <h2>Comparison unavailable</h2>
          <p>We couldn’t load a complete review. The daily League and work history are separate.</p>
          <button onClick={() => location.reload()}>Try again</button>
        </main>
      </>,
    ),
  )
