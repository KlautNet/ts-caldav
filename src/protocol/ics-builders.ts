import ICAL from "ical.js";
import { Alarm, Event, RecurrenceRule, Todo } from "../models";
import { PartialBy } from "./types";
import { toZonedTime } from "../utils/timezone";

const DURATION = /^[+-]?P/i;
const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/i;

/** Builds TRIGGER as a duration or, for a date-time, with VALUE=DATE-TIME. */
const buildTrigger = (alarm: Alarm): ICAL.Property => {
  const { trigger, related } = alarm;
  const prop = new ICAL.Property("trigger");

  if (DURATION.test(trigger)) {
    prop.setValue(ICAL.Duration.fromString(trigger));
    if (related) prop.setParameter("related", related);
    return prop;
  }

  if (!DATE_TIME.test(trigger)) {
    throw new Error(
      `Invalid alarm trigger "${trigger}": expected a duration such as "-PT15M" or a date-time such as "2026-12-01T09:00:00Z".`,
    );
  }
  if (related) {
    throw new Error(
      `Invalid alarm trigger "${trigger}": RELATED only applies to a duration, not to an absolute date-time.`,
    );
  }

  const zoned = /(Z|[+-]\d{2}:\d{2})$/i.test(trigger);
  prop.resetType("date-time");
  prop.setValue(
    zoned
      ? ICAL.Time.fromJSDate(new Date(trigger), true)
      : // A floating time is invalid per RFC 5545 but kept as read.
        ICAL.Time.fromDateTimeString(trigger),
  );
  return prop;
};

const addAlarms = (component: ICAL.Component, alarms?: Event["alarms"]) => {
  if (!alarms) return;

  for (const alarm of alarms) {
    const valarm = new ICAL.Component("valarm");
    valarm.addProperty(buildTrigger(alarm));
    valarm.addPropertyWithValue("action", alarm.action);

    if (alarm.action === "DISPLAY" && alarm.description) {
      valarm.addPropertyWithValue("description", alarm.description);
    } else if (alarm.action === "EMAIL") {
      if (alarm.summary) valarm.addPropertyWithValue("summary", alarm.summary);
      if (alarm.description)
        valarm.addPropertyWithValue("description", alarm.description);
      for (const attendee of alarm.attendees) {
        valarm.addPropertyWithValue("attendee", attendee);
      }
    }

    component.addSubcomponent(valarm);
  }
};

const addCustomFields = (
  component: ICAL.Component,
  customFields?: Record<string, string | string[]>,
) => {
  if (!customFields) return;

  for (const [key, value] of Object.entries(customFields)) {
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) {
      component.addPropertyWithValue(key.toLowerCase(), v);
    }
  }
};

/**
 * Builds the iCalendar time value for a date, matching the component's value
 * type: whole-day components carry DATE values, everything else DATE-TIME.
 */
export const occurrenceTime = (date: Date, wholeDay?: boolean): ICAL.Time =>
  wholeDay
    ? ICAL.Time.fromDateString(date.toISOString().split("T")[0])
    : ICAL.Time.fromJSDate(date, true);

const addDateList = (
  component: ICAL.Component,
  name: "exdate" | "rdate",
  dates: Date[] | undefined,
  wholeDay?: boolean,
) => {
  if (!dates?.length) return;

  // One property carrying every value, which is what servers round-trip most
  // predictably (RFC 5545 §3.8.5 allows either form).
  const prop = new ICAL.Property(name, component);
  prop.resetType(wholeDay ? "date" : "date-time");
  prop.setValues(dates.map((date) => occurrenceTime(date, wholeDay)));
  component.addProperty(prop);
};

/**
 * Writes a DATE-TIME property. With a known `tzid` the value is the wall-clock
 * time in that zone plus a `TZID` parameter; a UTC value must not carry a
 * `TZID` (RFC 5545 §3.3.5), and clients that honour the parameter over the
 * trailing `Z` would otherwise shift the event by the zone's offset. An
 * unknown zone falls back to plain UTC.
 */
const addDateTime = (
  component: ICAL.Component,
  name: "dtstart" | "dtend",
  date: Date,
  tzid?: string,
) => {
  const zoned = tzid ? toZonedTime(date, tzid) : undefined;
  if (zoned) {
    const prop = component.addPropertyWithValue(name, zoned);
    prop.setParameter("tzid", tzid!);
  } else {
    component.addPropertyWithValue(name, ICAL.Time.fromJSDate(date, true));
  }
};

/** An `ICAL.Recur` makes ical.js write `UNTIL` in the RFC 5545 basic format. */
const buildRecur = (rule: RecurrenceRule, wholeDay?: boolean): ICAL.Recur => {
  // A numeric wkst is ical.js's own weekday number.
  const wkst = rule.wkst
    ? /^\d$/.test(rule.wkst)
      ? Number(rule.wkst)
      : ICAL.Recur.icalDayToNumericDay(rule.wkst)
    : undefined;

  // fromData rejects keys that are present but undefined.
  return ICAL.Recur.fromData({
    ...(rule.freq ? { freq: rule.freq } : {}),
    ...(rule.interval ? { interval: rule.interval } : {}),
    ...(rule.count ? { count: rule.count } : {}),
    ...(rule.until ? { until: occurrenceTime(rule.until, wholeDay) } : {}),
    ...(wkst !== undefined ? { wkst } : {}),
    ...(rule.byday ? { byday: rule.byday } : {}),
    ...(rule.bymonthday ? { bymonthday: rule.bymonthday } : {}),
    ...(rule.bymonth ? { bymonth: rule.bymonth } : {}),
  });
};

const newCalendar = (prodId: string): ICAL.Component => {
  const vcalendar = new ICAL.Component(["vcalendar", [], []]);
  vcalendar.addPropertyWithValue("version", "2.0");
  vcalendar.addPropertyWithValue("prodid", prodId);
  return vcalendar;
};

export const buildEventComponent = (
  event: PartialBy<Event, "uid" | "etag" | "href">,
  uid: string,
): ICAL.Component => {
  const vevent = new ICAL.Component("vevent");
  const e = new ICAL.Event(vevent);
  e.uid = uid;
  vevent.addPropertyWithValue(
    "dtstamp",
    ICAL.Time.fromJSDate(new Date(), true),
  );

  if (event.wholeDay) {
    const startDateStr = event.start.toISOString().split("T")[0];
    const endDateStr = event.end
      ? event.end.toISOString().split("T")[0]
      : startDateStr;

    const endExclusive = new Date(endDateStr + "T00:00:00Z");
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);

    e.startDate = ICAL.Time.fromDateString(startDateStr);
    e.endDate = ICAL.Time.fromDateString(
      endExclusive.toISOString().split("T")[0],
    );
  } else {
    addDateTime(vevent, "dtstart", event.start, event.startTzid);
    addDateTime(vevent, "dtend", event.end, event.endTzid);
  }

  e.summary = event.summary;
  e.description = event.description || "";
  e.location = event.location || "";
  if (event.status) vevent.addPropertyWithValue("status", event.status);

  if (event.recurrenceRule) {
    vevent.addPropertyWithValue(
      "rrule",
      buildRecur(event.recurrenceRule, event.wholeDay),
    );
  }
  if (event.sequence !== undefined)
    vevent.addPropertyWithValue("sequence", event.sequence);

  if (event.recurrenceId) {
    vevent.addPropertyWithValue(
      "recurrence-id",
      occurrenceTime(event.recurrenceId, event.wholeDay),
    );
  }
  addDateList(vevent, "exdate", event.exdates, event.wholeDay);
  addDateList(vevent, "rdate", event.rdates, event.wholeDay);

  addCustomFields(vevent, event.customFields);
  addAlarms(vevent, event.alarms);

  return vevent;
};

export const buildEventICSData = (
  event: PartialBy<Event, "uid" | "etag" | "href">,
  uid: string,
  prodId: string,
): string => {
  const vcalendar = newCalendar(prodId);
  vcalendar.addSubcomponent(buildEventComponent(event, uid));
  return vcalendar.toString();
};

export const buildTodoComponent = (
  todo: PartialBy<Todo, "uid" | "etag" | "href">,
  uid: string,
): ICAL.Component => {
  const vtodo = new ICAL.Component("vtodo");
  vtodo.addPropertyWithValue("uid", uid);
  vtodo.addPropertyWithValue(
    "dtstamp",
    ICAL.Time.fromJSDate(new Date(), true),
  );

  if (todo.start)
    vtodo.addPropertyWithValue("dtstart", ICAL.Time.fromJSDate(todo.start, true));
  if (todo.due)
    vtodo.addPropertyWithValue("due", ICAL.Time.fromJSDate(todo.due, true));
  if (todo.completed)
    vtodo.addPropertyWithValue(
      "completed",
      ICAL.Time.fromJSDate(todo.completed, true),
    );
  vtodo.addPropertyWithValue("summary", todo.summary);
  if (todo.description) vtodo.addPropertyWithValue("description", todo.description);
  if (todo.location) vtodo.addPropertyWithValue("location", todo.location);
  if (todo.status) vtodo.addPropertyWithValue("status", todo.status);
  if (todo.sortOrder !== undefined)
    vtodo.addPropertyWithValue("X-APPLE-SORT-ORDER", todo.sortOrder);
  if (todo.sequence !== undefined)
    vtodo.addPropertyWithValue("sequence", todo.sequence);

  addCustomFields(vtodo, todo.customFields);
  addAlarms(vtodo, todo.alarms);

  return vtodo;
};

export const buildTodoICSData = (
  todo: PartialBy<Todo, "uid" | "etag" | "href">,
  uid: string,
  prodId: string,
): string => {
  const vcalendar = newCalendar(prodId);
  vcalendar.addSubcomponent(buildTodoComponent(todo, uid));
  return vcalendar.toString();
};

