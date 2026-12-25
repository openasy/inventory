// The stub Invoices and Purchasing of e2e/run.sh, in a container of their own: the tests' fake, which answers in the
// shapes their openapi.json give (server/siblings.json), with one product marked as stock, an invoice that sold five of
// it, and a delivery of 30 adapters.
import { catalogItem, receivedLine, soldLine, startFakes } from "../server/fakes.ts";

const fakes = await startFakes({ port: Number(process.env.STUBS_PORT ?? 4100), host: "0.0.0.0" });
fakes.state.catalog = [catalogItem("MUG-01", "Mug, 350 ml"), catalogItem("SVC-INSTALL", "Installation", { stock: false })];
fakes.state.movements = [soldLine(1, "MUG-01", -5, { number: "GIB2026000000101" })];
fakes.state.received = [receivedLine(1, "ADP-65W", 30, { unitPrice: 60_000 })];
console.log(`stub products on ${fakes.base}`);
