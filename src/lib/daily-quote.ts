// One motivation / team-spirit line per day, shown under the dashboard greeting.
// Everyone sees the same line on the same calendar day, and it changes at local
// midnight. The list is long enough that a line does not repeat for two months.
const DAILY_QUOTES: string[] = [
  'Small fixes, shipped daily, add up to great products.',
  'A ticket closed well is a customer who trusts us more.',
  'We win as a team. Ask early, help often.',
  'Clear notes today save someone an hour tomorrow.',
  'Progress beats perfection. Move one thing forward.',
  'Every customer issue is a chance to earn their confidence.',
  'Great teams share context, not just tasks.',
  'Do the next right thing, then the one after that.',
  'Own it end to end, and hand it over clean.',
  'A quick update is better than a perfect silence.',
  'Strong teams celebrate the small wins too.',
  'Solve the root cause once, and it stays solved.',
  'Be the teammate you would want on a busy day.',
  'Calm focus beats frantic speed.',
  'Today is a good day to clear the oldest ticket.',
  'Listen first. The customer usually tells you the fix.',
  'Kindness in a hand-off makes the whole chain faster.',
  'Consistency builds the trust that talent alone cannot.',
  'When one of us is stuck, all of us are stuck. Speak up.',
  'Measure twice, migrate once.',
  'Leave every ticket a little clearer than you found it.',
  'Big results are just small steps done on time.',
  'Curiosity finds the bug. Patience fixes it.',
  'Good work is quiet. Great teamwork is visible.',
  'Focus on what you can move today.',
  'Share what you learned. Someone needs it next week.',
  'Reliability is a feature. Let us ship it every day.',
  'Every resolved ticket is a promise kept.',
  'Together we cover each other’s blind spots.',
  'Start with the hardest task while the coffee is warm.',
  'A thank-you to a teammate costs nothing and lifts everyone.',
  'Be precise with details, generous with help.',
  'The best time to ask a question is before it becomes a blocker.',
  'Done and documented beats done and forgotten.',
  'Our customers feel our teamwork, even when they never see it.',
  'One clear status update can unblock three people.',
  'Pressure is easier when it is shared.',
  'Aim for fewer reopens, not just more closes.',
  'Respect the SLA. Respect the customer’s time.',
  'Learn from every escalation, then make it rarer.',
  'Good teams fix problems. Great teams prevent them.',
  'Make it work, make it right, then make it fast.',
  'The ticket queue is a team sport.',
  'Energy is contagious. Bring the good kind today.',
  'A little extra care now avoids a lot of rework later.',
  'Trust your teammates, and give them reasons to trust you.',
  'Clarity is kindness, in every comment you write.',
  'Celebrate the fix, then write down how you found it.',
  'Keep promises small and keep them all.',
  'We are only as strong as our hand-offs.',
  'Every expert on this team was once a beginner. Help one today.',
  'Focus, finish, then pick up the next one.',
  'Ask “what does the customer need?” and the priority becomes clear.',
  'Better together, every single day.',
  'A good day is one where someone else’s work got easier because of you.',
  'Turn today’s surprise into tomorrow’s checklist.',
  'Steady effort wins the week.',
  'Lift each other up. The work gets lighter.',
  'Quality is everyone’s job, not just QA’s.',
  'End the day with a clean hand-off and a clear head.',
];

/**
 * The line for a given day (defaults to today, in the viewer's local time).
 * `offset` steps forward through the list from that day's line — the
 * dashboard uses it when someone clicks the quote to see another one.
 */
export function getDailyQuote(date: Date = new Date(), offset = 0): string {
  const dayNumber = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000,
  );
  return DAILY_QUOTES[(dayNumber + offset) % DAILY_QUOTES.length];
}
