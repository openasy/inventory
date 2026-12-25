// The stub Invoices of e2e/run.sh, in a container of its own: the tests' fake, which answers in the shapes Invoices'
// openapi.json gives (server/siblings.json), with one product marked as stock and an invoice that sold five of it.
import { catalogItem, soldLine, startFakes } from "../server/fakes.ts";

const fakes = await startFakes({ port: Number(process.env.STUBS_PORT ?? 4100), host: "0.0.0.0" });
fakes.state.catalog = [catalogItem("MUG-01", "Mug, 350 ml"), catalogItem("SVC-INSTALL", "Installation", { stock: false })];
fakes.state.movements = [soldLine(1, "MUG-01", -5, { number: "GIB2026000000101" })];
console.log(`stub products on ${fakes.base}`);
