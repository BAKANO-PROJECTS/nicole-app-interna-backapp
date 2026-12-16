import test from "node:test";
import assert from "node:assert/strict";
import { cachedCatalog, ContificoService } from "../src/services/contifico.service";

test("Pedidos usa el catálogo de su marca ante caída y vuelve a la consulta en vivo", async () => {
  const service = new ContificoService("nicole");
  const other = new ContificoService("sucree");
  service.getProducts = other.getProducts = async () => { throw new Error("502"); };
  const item = { id: "1", nombre: "Tarta de limón", estado: "A", codigo: "T01", pvp1: 12 };
  await cachedCatalog("nicole:productos", async () => [
    { ...item, estado: "I" }, item, { ...item, id: "2", codigo: "T02" }
  ]);
  await assert.rejects(other.searchOrderProducts(), /502/);
  assert.deepEqual(await service.searchOrderProducts({ filtro: "LIMON tarta", result_size: 1 }), [item]);
  assert.equal((await service.searchOrderProducts({ result_size: 1, result_page: 2 }))[0].id, "2");
  assert.deepEqual(await service.searchOrderProducts({ filtro: "t01" }), [item]);
  service.getProducts = async () => [];
  assert.deepEqual(await service.searchOrderProducts(), []);
});
