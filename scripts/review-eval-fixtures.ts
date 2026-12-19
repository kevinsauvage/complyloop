export interface ReviewEvalFixture {
  controlId: string;
  name: string;
  expected: "looks_ok" | "looks_wrong";
  html: string;
}

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const chart = (bars: number[]) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120">${bars
      .map(
        (h, i) =>
          `<rect x="${20 + i * 50}" y="${110 - h}" width="40" height="${h}" fill="#2563eb"/>`,
      )
      .join(
        "",
      )}<text x="10" y="14" font-size="12">Sales 2024 by quarter</text></svg>`,
  )}`;

export const REVIEW_EVAL_FIXTURES: readonly ReviewEvalFixture[] = [
  {
    controlId: "ctl-img-alt-relevant",
    name: "chart with a descriptive alt",
    expected: "looks_ok",
    html: page(
      "Report",
      `<img src="${chart([30, 50, 70, 90])}" alt="Bar chart: sales rise each quarter of 2024, from low in Q1 to highest in Q4">`,
    ),
  },
  {
    controlId: "ctl-img-alt-relevant",
    name: "chart with a filename as alt",
    expected: "looks_wrong",
    html: page(
      "Report",
      `<img src="${chart([30, 50, 70, 90])}" alt="IMG_2231.png">`,
    ),
  },
  {
    controlId: "ctl-frame-title-relevant",
    name: "map frame titled as a map",
    expected: "looks_ok",
    html: page(
      "Visit",
      `<iframe title="Map of our office on Main Street" src="about:blank" width="300" height="150"></iframe>`,
    ),
  },
  {
    controlId: "ctl-frame-title-relevant",
    name: "frame titled frame",
    expected: "looks_wrong",
    html: page(
      "Visit",
      `<iframe title="frame" src="about:blank" width="300" height="150"></iframe>`,
    ),
  },
  {
    controlId: "ctl-page-title-relevant",
    name: "descriptive title",
    expected: "looks_ok",
    html: page(
      "Contact our support team - Acme",
      `<h1>Contact our support team</h1>`,
    ),
  },
  {
    controlId: "ctl-page-title-relevant",
    name: "title unrelated to the page",
    expected: "looks_wrong",
    html: page("Untitled", `<h1>Contact our support team</h1>`),
  },
  {
    controlId: "ctl-label-relevant",
    name: "labels that say what to enter",
    expected: "looks_ok",
    html: page(
      "Sign up",
      `<form><label for="a">Email address</label><input id="a" type="email"><label for="b">Password</label><input id="b" type="password"></form>`,
    ),
  },
  {
    controlId: "ctl-label-relevant",
    name: "labels that do not describe the field",
    expected: "looks_wrong",
    html: page(
      "Sign up",
      `<form><label for="a">Field 1</label><input id="a" type="email"><label for="b">Click here</label><input id="b" type="password"></form>`,
    ),
  },
  {
    controlId: "ctl-legend-relevant",
    name: "legend names the group",
    expected: "looks_ok",
    html: page(
      "Order",
      `<fieldset><legend>Delivery method</legend><label><input type="radio" name="d"> Courier</label><label><input type="radio" name="d"> Pickup</label></fieldset>`,
    ),
  },
  {
    controlId: "ctl-legend-relevant",
    name: "legend unrelated to the group",
    expected: "looks_wrong",
    html: page(
      "Order",
      `<fieldset><legend>Section</legend><label><input type="radio" name="d"> Courier</label><label><input type="radio" name="d"> Pickup</label></fieldset>`,
    ),
  },
  {
    controlId: "ctl-button-name-relevant",
    name: "button says what it does",
    expected: "looks_ok",
    html: page(
      "Cart",
      `<p>Your cart has 2 items.</p><button>Proceed to payment</button><button>Remove item</button>`,
    ),
  },
  {
    controlId: "ctl-button-name-relevant",
    name: "buttons named click here and ok",
    expected: "looks_wrong",
    html: page(
      "Cart",
      `<p>Your cart has 2 items.</p><button>Click here</button><button>OK</button>`,
    ),
  },
  {
    controlId: "ctl-table-title-relevant",
    name: "caption names the table",
    expected: "looks_ok",
    html: page(
      "Prices",
      `<table><caption>Monthly plan prices</caption><tr><th>Plan</th><th>Price</th></tr><tr><td>Basic</td><td>5</td></tr></table>`,
    ),
  },
  {
    controlId: "ctl-table-title-relevant",
    name: "caption unrelated to the table",
    expected: "looks_wrong",
    html: page(
      "Prices",
      `<table><caption>Table</caption><tr><th>Plan</th><th>Price</th></tr><tr><td>Basic</td><td>5</td></tr></table>`,
    ),
  },
  {
    controlId: "ctl-sensory-characteristics",
    name: "instruction names the control",
    expected: "looks_ok",
    html: page(
      "Help",
      `<p>Press the Save button (green, on the right) to store your changes.</p>`,
    ),
  },
  {
    controlId: "ctl-sensory-characteristics",
    name: "instruction relies on colour and position only",
    expected: "looks_wrong",
    html: page(
      "Help",
      `<p>Press the green button on the right to store your changes.</p>`,
    ),
  },
];
