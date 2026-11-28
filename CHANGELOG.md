# Changelog

All notable changes to this project are documented here. This project adheres
to [Semantic Versioning](https://semver.org/). While the package is pre-`1.0`,
minor releases may carry notable internal changes worth reviewing.

## Unreleased

### Fixed

- **Alarm triggers keep their timing on a read and write** (#33). Parsing
  dropped the trigger's parameters, so an absolute `TRIGGER;VALUE=DATE-TIME`
  could not be told apart from a duration, and `RELATED=END` was lost.
  Writing always treated the trigger as a duration, so an event or to-do
  with an absolute alarm could not be updated (`invalid duration value`).
  Absolute triggers are now written with `VALUE=DATE-TIME` in UTC, and an
  invalid trigger is rejected with a clear message.

### Added

- `Alarm.related` (`"START"` | `"END"`): which end of the event or to-do a
  duration trigger counts from, read from and written to `RELATED`.
- `Alarm.trigger` accepts an absolute date-time such as
  `"2026-12-01T09:00:00Z"` in addition to a duration.

## 0.4.6

### Fixed

- **`updateEvent` / `updateTodo` no longer drop what the model does not cover**
  (#32). Updates rebuilt the resource from the `Event` / `Todo` alone, so a
  title-only change removed attendee and organizer parameters (`CN`,
  `PARTSTAT`, `ROLE`, `RSVP`), kept only the first value of `CATEGORIES` or
  `RESOURCES`, corrupted `GEO` and binary `ATTACH` values, dropped alarm
  parameters such as `RELATED=END`, and deleted `VTIMEZONE` and recurrence
  overrides. Updates now amend the stored resource: only the properties of
  changed fields are rewritten, and a changed `customFields` entry keeps the
  parameters of the values that are still listed.
- **`DURATION` is no longer returned in `customFields`.** It was written back
  next to `DTEND`, which RFC 5545 forbids; `end` already represents it.

### Added

- `Event.ics` / `Todo.ics`: the calendar data the item was read from. Updates
  use it to preserve the resource; an item without it is built from the model
  as before.

## 0.4.5

### Fixed

- **`RRULE` `UNTIL` is written in the format RFC 5545 requires** (#29). It was
  serialized in ISO 8601 extended form (`UNTIL=2030-12-30T10:00:00Z`), which
  Radicale rejects with `400` on create, and which ical.js cannot read back: a
  whole-day series came back with an `until` more than a year early, and a
  timed series made `getEvents` throw — taking every other event in the same
  response down with it. The rule is now built as an `ICAL.Recur`, which
  writes `UNTIL=20301230T100000Z` / `UNTIL=20301230`. Series already stored
  in the old form are repaired on read, so they parse and the next
  `updateEvent` writes them back correctly.
- **`wkst` is written, and read back as a weekday.** It was dropped on write
  and came back as ical.js's internal number (`"2"`) on read; it is now `"MO"`
  and so on in both directions. The old numeric form is still accepted.

### Added

- **`SEQUENCE` is read and incremented on update** (#30). `Event` and `Todo`
  gain `sequence?: number`; `updateEvent` / `updateTodo` write the read value
  plus one (or `1` when there was none) and return the value written. Servers
  such as Open-Xchange reject an update whose `SEQUENCE` is behind the stored
  one, which made every second update fail. `createEvent` / `createTodo` write
  `SEQUENCE` only when given one.
- **`CalDAVError` keeps the server's response body** (#31). `responseBody`
  holds the body of the failed response, and `precondition` the local name of
  the element inside a `DAV:error` body (e.g. `no-uid-conflict`). Both are
  preserved through the higher-level errors thrown by `createEvent`,
  `updateEvent`, `deleteEvent`, `getEvents` and their todo counterparts.

## 0.4.4

### Fixed

- **Calendar data with numeric character references now parses** (#28).
  `getEvents` / `getTodos` threw `invalid ical body` against servers that send
  the line breaks inside `calendar-data` as `&#xA;` or `&#10;` (Migadu, for
  one), and silently returned nothing for `&#xD;`. Only `&#13;` was handled.
  The XML parser now decodes every numeric reference, so the same applies to
  names, ETags and property values (`Caf&#xE9;` is read as `Café`).
- **Text that only looks like a character reference is left alone.** A summary
  containing the literal text `&#13;` (sent as `&amp;#13;`) was decoded a second
  time into a carriage return.
- **Numeric-looking values are no longer dropped.** A calendar named `2026`
  came back with an empty `displayName`, and an all-digit ctag or ETag came
  back as `undefined` / `""`, because the XML parser converted them to numbers.


### Added

- **Occurrence-level editing for recurring events.** `updateOccurrence` changes
  a single occurrence by writing an override component (same UID, plus a
  `RECURRENCE-ID`) into the series resource, and `deleteOccurrence` removes one
  occurrence via `EXDATE` — or, with `{ scope: "thisAndFuture" }`, that
  occurrence and every later one by truncating the rule with `UNTIL`. Both read
  the resource, amend it and write it back, so existing overrides survive; a
  `thisAndFuture` cut at the first occurrence deletes the series outright and
  reports `seriesDeleted`.
- **`RECURRENCE-ID`, `EXDATE` and `RDATE` are written.** `Event` gains
  `recurrenceId` (set on an override, carrying the original start of the
  occurrence it replaces), plus `exdates` and `rdates` on the master. They were
  previously dropped on write.
- New public types: `OccurrenceScope`, `OccurrenceChanges`, `OccurrenceRef` and
  `OccurrenceResult`.

### Changed

- **`RECURRENCE-ID`, `EXDATE` and `RDATE` are no longer returned in
  `customFields`.** `getEvents` now parses them into `Event.recurrenceId`,
  `Event.exdates` and `Event.rdates` as `Date` values. Code that read them from
  `customFields` needs to switch to the new fields.

### Fixed

- **Timezone-aware events are no longer written as UTC with a `TZID`** (#27).
  `createEvent` and `updateEvent` wrote `DTSTART;TZID=Europe/Vienna:...T110000Z`,
  a UTC value carrying a `TZID` parameter, which RFC 5545 forbids. Clients
  resolve that ambiguity differently: iOS Calendar honoured the `TZID` and
  showed the event shifted by the zone's offset. The value is now the
  wall-clock time in the zone (`...T130000`), converted with the runtime's
  `Intl` zone data; a `TZID` the runtime does not know (e.g. a Windows zone
  name) falls back to plain UTC without the parameter.
- **A `TZID` without a matching `VTIMEZONE` is read in that zone, not in the
  process's local zone** (#27). ical.js resolves a `TZID` only through a
  `VTIMEZONE` embedded in the resource, so `DTSTART;TZID=Europe/Vienna:...`
  from a server that stores none parsed as a floating time and `getEvents`
  returned an instant that depended on the server process's `TZ`. Start, end,
  `RECURRENCE-ID`, `EXDATE` and `RDATE` now resolve through the same `Intl`
  data, and `updateOccurrence` / `deleteOccurrence` match occurrences the same
  way.
## 0.4.2

### Fixed

- **`Event.status` is now written to the `VEVENT`** (#26). `createEvent` and
  `updateEvent` silently dropped the field, so a status set on an event never
  reached the server (`getEvents` then read it back as `undefined`). The VTODO
  builder already emitted `STATUS`; the VEVENT builder now does too.
- **`deleteEvent` / `deleteTodo` no longer fail on items the server named
  itself** (#25). The delete URL was always built as `<calendar>/<uid>.ics`,
  which 404s for every item stored under a server-chosen filename — Nextcloud's
  web UI, for one, uses a filename unrelated to the event UID. The item's own
  `href` is now used when available, and a UID-only call that 404s falls back to
  looking the href up by UID.
- **A weak ETag is no longer sent as an `If-Match` validator on delete** (#25),
  which servers reject with `412`. This matches how `updateEvent` / `updateTodo`
  already handled weak ETags.

### Changed

- `deleteEvent(calendarUrl, event, etag?)` and `deleteTodo(calendarUrl, todo,
  etag?)` accept the item itself (or any object with `href`/`uid`/`etag`) in
  addition to a bare UID string, and default the `If-Match` validator to the
  passed item's ETag. Existing UID-string calls keep working. The new
  `DeleteTarget` type is exported from the package entry point.

## 0.4.0

### Changed

- **HTTP layer migrated from `axios` to the runtime's native `fetch`.** `axios`
  is no longer a dependency. The public API (methods, arguments, return types,
  and `CalDAVError`) is unchanged, but a few behavioral details differ — see
  below. Node.js **18 or newer** is now required (added `engines.node >= 18`),
  since native `fetch` is used.
- `CalDAVOptions.headers` is now typed as `Record<string, string>` instead of
  the axios-specific `AxiosHeaders`. Plain header objects continue to work
  unchanged; only code that explicitly typed headers as `AxiosHeaders` needs
  updating.
- **Unified error handling: every failure thrown from a public method is now a
  `CalDAVError`** with an optional `.status` (HTTP status code) and `.cause`
  (the underlying error). Previously some read paths (e.g. `getCalendars`,
  `getCtag`, `syncChanges`) could surface an axios error or an internal
  transport error. Timeouts and network failures are wrapped too. Replace any
  `axios.isAxiosError(...)` checks with `error instanceof CalDAVError`.

### Fixed

- **Sub-path `baseUrl` no longer doubles the path segment on `getEvents` /
  `getTodos` / multiget** (#23). Under axios, a `baseUrl` such as Baikal's
  `http://host/dav.php/` combined with an absolute calendar href like
  `/dav.php/calendars/user/default/` produced a doubled
  `…/dav.php/dav.php/…` REPORT URL (404). The `fetch` layer resolves URLs with
  WHATWG `new URL(url, baseUrl)`, which replaces the whole path for an
  absolute-path href, so the request now hits the calendar exactly once. The
  resulting `CalDAVError` also carries the real `.status`/`.cause` instead of a
  generic message, making such issues diagnosable.
- **`rejectUnauthorized: false` works again.** During the initial `fetch`
  migration this option was accepted but silently ignored. It is now honored in
  Node.js via an [`undici`](https://www.npmjs.com/package/undici) dispatcher
  (install `undici`, or set `NODE_TLS_REJECT_UNAUTHORIZED=0`). On runtimes where
  TLS verification cannot be disabled (browsers, React Native, or Node without
  `undici`), a warning is logged instead of the option being silently dropped.

### Added

- Opt-in server-side expansion of recurring events/todos via the
  `expand?: boolean` option on `getEvents()` and `getTodos()`.
- `/dav.php` added to the auto-discovery candidate roots, so Baikal / sabre/dav
  deployments are discovered without manually pinning `baseUrl` to the sub-path.
- New exported types: `AuthOptions`, `CalDAVClientCache`, `EventRef`,
  `EventStatus`, `TodoRef`, `TodoStatus`, `SupportedComponent`,
  `SyncChangesResult`, `SyncTodosResult`, `VTimezone`, and the `EVENT_STATUSES`
  / `TODO_STATUSES` constants.

### Internal

- Extracted the monolithic client into `protocol/` and `utils/` modules.
- Added request timeouts and optional request logging (`requestTimeout`,
  `logRequests`).
