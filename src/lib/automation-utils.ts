/**
 * Cron expression utilities for automation scheduling.
 * Supports standard 5-field cron: minute hour day month weekday
 */

export function parseCron(expression: string): { minute: string; hour: string; day: string; month: string; weekday: string } | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  return {
    minute: parts[0],
    hour: parts[1],
    day: parts[2],
    month: parts[3],
    weekday: parts[4],
  };
}

export function formatCron(parsed: { minute: string; hour: string; day: string; month: string; weekday: string }): string {
  return `${parsed.minute} ${parsed.hour} ${parsed.day} ${parsed.month} ${parsed.weekday}`;
}

export function isCronNextRun(parsed: { minute: string; hour: string; day: string; month: string; weekday: string }): Date | null {
  const now = new Date();
  const next = new Date();

  // Simple next-run calculation - find the next matching time
  for (let i = 0; i < 1000; i++) {
    const testDate = new Date(next.getTime());
    testDate.setMinutes(testDate.getMinutes() + i);

    const minute = String(testDate.getMinutes()).padStart(2, "0");
    const hour = String(testDate.getHours()).padStart(2, "0");
    const day = String(testDate.getDate()).padStart(2, "0");
    const month = String(testDate.getMonth() + 1).padStart(2, "0"); // Months are 0-indexed
    const weekday = String(testDate.getDay()).padStart(2, "0");

    if (
      minute === parsed.minute &&
      hour === parsed.hour &&
      day === parsed.day &&
      month === parsed.month &&
      weekday === parsed.weekday
    ) {
      return testDate;
    }
  }

  return null;
}

export function getNextCronRun(cronExpression: string): Date | null {
  const parsed = parseCron(cronExpression);
  if (!parsed) return null;
  return isCronNextRun(parsed);
}