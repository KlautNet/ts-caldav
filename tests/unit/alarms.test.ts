import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import ICAL from "ical.js";
import { CalDAVClient } from "../../src/client";
import { parseEvents, parseTodos } from "../../src/utils/parser";

const CAL = "https://example.com/calendars/u/default/";

const wrap = (ics: string) => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/calendars/u/default/item-1.ics</d:href>
    <d:propstat>
      <d:prop><d:getetag>"1"</d:getetag><c:calendar-data><![CDATA[${ics}]]></c:calendar-data></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

const lines = (...l: string[]) => [...l, ""].join("\r\n");

const ALARMS = [
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Absolute",
  "TRIGGER;VALUE=DATE-TIME:20261201T090000Z",
  "END:VALARM",
  "BEGIN:VALARM",
  "ACTION:AUDIO",
  "TRIGGER;RELATED=END:-PT15M",
  "END:VALARM",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Start",
  "TRIGGER:-PT30M",
  "END:VALARM",
];

const EVENT = lines(
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Other//EN",
  "BEGIN:VEVENT",
  "UID:evt-1",
  "DTSTAMP:20261101T000000Z",
  "DTSTART:20261201T100000Z",
  "DTEND:20261201T110000Z",
  "SUMMARY:Review",
  ...ALARMS,
  "END:VEVENT",
  "END:VCALENDAR",
);

const TODO = lines(
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Other//EN",
  "BEGIN:VTODO",
  "UID:todo-1",
  "DTSTAMP:20261101T000000Z",
  "DTSTART:20261201T100000Z",
  "DUE:20261201T180000Z",
  "SUMMARY:File report",
  ...ALARMS,
  "END:VTODO",
  "END:VCALENDAR",
);

let captured = "";

beforeEach(() => {
  captured = "";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        captured = init.body as string;
        return new Response(null, { status: 204, headers: { etag: '"2"' } });
      }
      return new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const client = () =>
  CalDAVClient.createFromCache(
    {
      baseUrl: "https://example.com",
      auth: { type: "basic", username: "u", password: "p" },
    },
    { userPrincipal: "/principals/u/", calendarHome: "/calendars/u/" },
  );

/** The TRIGGER lines of the written resource, unfolded. */
const triggers = (name: "vevent" | "vtodo") =>
  new ICAL.Component(ICAL.parse(captured))
    .getFirstSubcomponent(name)!
    .getAllSubcomponents("valarm")
    .map((valarm) => valarm.getFirstProperty("trigger")!.toICALString());

const EXPECTED_TRIGGERS = [
  "TRIGGER;VALUE=DATE-TIME:20261201T090000Z",
  "TRIGGER;RELATED=END:-PT15M",
  "TRIGGER:-PT30M",
];

describe("alarm triggers (#33)", () => {
  test("parsing keeps absolute times and RELATED", async () => {
    const [event] = await parseEvents(wrap(EVENT));
    expect(event.alarms).toEqual([
      {
        action: "DISPLAY",
        trigger: "2026-12-01T09:00:00Z",
        description: "Absolute",
      },
      { action: "AUDIO", trigger: "-PT15M", related: "END" },
      { action: "DISPLAY", trigger: "-PT30M", description: "Start" },
    ]);

    const [todo] = await parseTodos(wrap(TODO));
    expect(todo.alarms).toEqual(event.alarms);
  });

  test("an unchanged event writes back without error", async () => {
    const [event] = await parseEvents(wrap(EVENT));
    await client().updateEvent(CAL, { ...event, summary: "Review (moved)" });
    expect(triggers("vevent")).toEqual(EXPECTED_TRIGGERS);
  });

  test("an unchanged todo writes back without error", async () => {
    const [todo] = await parseTodos(wrap(TODO));
    await client().updateTodo(CAL, { ...todo, summary: "File report today" });
    expect(triggers("vtodo")).toEqual(EXPECTED_TRIGGERS);
  });

  test("rebuilding the alarms from the model keeps their timing", async () => {
    const [event] = await parseEvents(wrap(EVENT));
    // Without the stored resource, everything is built from the model.
    await client().updateEvent(CAL, { ...event, ics: undefined });
    expect(triggers("vevent")).toEqual(EXPECTED_TRIGGERS);
  });

  test("adding an alarm keeps the timing of the others", async () => {
    const [event] = await parseEvents(wrap(EVENT));
    await client().updateEvent(CAL, {
      ...event,
      alarms: [...event.alarms!, { action: "AUDIO", trigger: "PT0S" }],
    });
    expect(triggers("vevent")).toEqual([...EXPECTED_TRIGGERS, "TRIGGER:PT0S"]);
  });

  test("absolute triggers are written in UTC", async () => {
    await client().createEvent(CAL, {
      start: new Date("2026-12-01T10:00:00Z"),
      end: new Date("2026-12-01T11:00:00Z"),
      summary: "Created",
      alarms: [
        // As produced by Date#toISOString().
        { action: "AUDIO", trigger: "2026-12-01T09:00:00.000Z" },
        { action: "AUDIO", trigger: "2026-12-01T10:00:00+02:00" },
        { action: "AUDIO", trigger: "-PT5M", related: "START" },
      ],
    });
    expect(triggers("vevent")).toEqual([
      "TRIGGER;VALUE=DATE-TIME:20261201T090000Z",
      "TRIGGER;VALUE=DATE-TIME:20261201T080000Z",
      "TRIGGER;RELATED=START:-PT5M",
    ]);
  });

  test("invalid triggers are rejected with a clear message", async () => {
    const create = (alarm: Parameters<CalDAVClient["createEvent"]>[1]["alarms"]) =>
      client().createEvent(CAL, {
        start: new Date("2026-12-01T10:00:00Z"),
        end: new Date("2026-12-01T11:00:00Z"),
        summary: "Invalid",
        alarms: alarm,
      });

    await expect(
      create([{ action: "AUDIO", trigger: "tomorrow" }]),
    ).rejects.toThrow(/Invalid alarm trigger "tomorrow"/);
    await expect(
      create([
        { action: "AUDIO", trigger: "2026-12-01T09:00:00Z", related: "END" },
      ]),
    ).rejects.toThrow(/RELATED only applies to a duration/);
  });
});
