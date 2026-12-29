// Analizadores de datos del visor: YAML, TOML, Parquet y TIFF (window.LPData).
import { load as yamlLoad, loadAll as yamlLoadAll } from 'js-yaml';
import { parse as parseToml } from 'smol-toml';
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import UTIF from 'utif';
window.LPData = { yaml: { load: yamlLoad, loadAll: yamlLoadAll }, parseToml, parquetMetadata, parquetReadObjects, compressors, UTIF };
