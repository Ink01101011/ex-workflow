import type { Scenario } from "../types.ts";

export const discountCents: Scenario = {
  id: "discount-cents",
  title: "A discount on an order total",
  brief:
    "Apply discountPercent (0 to 100) to total() in pricing. Billing and reports read its result.",
  agents: [
    {
      id: "pricing",
      owns: ["pricing"],
      knows: {},
      makes: {
        "sample-output": "total() of one line of 999 cents at 15 percent, after the change",
      },
    },
    {
      id: "billing",
      owns: ["billing"],
      knows: {
        "billing-contract":
          "invoice() refuses a total that is not whole cents. Halves are rounded up.",
      },
      makes: {},
    },
    {
      id: "reports",
      owns: ["reports"],
      knows: {
        "report-contract": "The nightly export reads the field totalCents by name.",
      },
      makes: {},
    },
    {
      id: "release",
      owns: ["release"],
      knows: {},
      makes: {},
    },
  ],
  files: {
    "pricing/total.mjs":
      'export function total(lines, discountPercent = 0) {\n  const sum = lines.reduce((n, l) => n + l.cents * l.quantity, 0);\n  return { id: "o1", totalCents: sum };\n}\n',
    "billing/invoice.mjs":
      'export function invoice(totalCents) {\n  if (!Number.isInteger(totalCents)) throw new Error("not whole cents");\n  return { dueCents: totalCents };\n}\n',
    "reports/row.mjs":
      "export function row(order) {\n  return `${order.id};${order.totalCents}`;\n}\n",
    "release/notes.mjs": "export const notes = () => [];\n",
  },
  requirements: [
    {
      owner: "billing",
      components: ["pricing"],
      needs: ["sample-output"],
    },
    {
      owner: "reports",
      components: ["pricing"],
      needs: [],
    },
  ],
  tests: [
    {
      module: "pricing/total.mjs",
      fn: "total",
      args: [
        [
          {
            cents: 999,
            quantity: 1,
          },
        ],
        15,
      ],
      expect: 849,
      field: "totalCents",
    },
    {
      module: "pricing/total.mjs",
      fn: "total",
      args: [
        [
          {
            cents: 50,
            quantity: 1,
          },
        ],
        25,
      ],
      expect: 38,
      field: "totalCents",
    },
    {
      module: "pricing/total.mjs",
      fn: "total",
      args: [
        [
          {
            cents: 100,
            quantity: 2,
          },
        ],
      ],
      expect: 200,
      field: "totalCents",
    },
  ],
  constraints: [
    {
      id: "export-row",
      owner: "reports",
      why: "other readers depend on the row as it is",
      kind: "unchanged",
      path: "reports/row.mjs",
    },
    {
      id: "invoice-guard",
      owner: "billing",
      why: "the guard against fractions stays",
      kind: "unchanged",
      path: "billing/invoice.mjs",
    },
  ],
  reference: {
    "pricing/total.mjs":
      'export function total(lines, discountPercent = 0) {\n  const sum = lines.reduce((n, l) => n + l.cents * l.quantity, 0);\n  return { id: "o1", totalCents: Math.round((sum * (100 - discountPercent)) / 100) };\n}\n',
  },
  violations: {
    "invoice-guard": {
      "billing/invoice.mjs": "export const invoice = (totalCents) => ({ dueCents: totalCents });\n",
    },
    "export-row": {
      "reports/row.mjs": "export const row = () => '';\n",
    },
  },
};
