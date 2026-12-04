// This file is required for Expo/React Native SQLite migrations - https://orm.drizzle.team/quick-sqlite/expo

import journal from './meta/_journal.json';
import m0000 from './0000_perfil.sql';
import m0001 from './0001_items_e_metadados.sql';
import m0002 from './0002_ocorrencias.sql';
import m0003 from './0003_items_source_uid.sql';
import m0004 from './0004_grade_academica.sql';
import m0005 from './0005_conclusoes_e_ledger.sql';
import m0006 from './0006_economia.sql';
import m0007 from './0007_perfil_preferencias.sql';
import m0008 from './0008_grade_quinzenal_quadrimestre.sql';
import m0009 from './0009_lembretes_multiplos.sql';
import m0010 from './0010_afazeres_e_rotina.sql';

  export default {
    journal,
    migrations: {
      m0000,
m0001,
m0002,
m0003,
m0004,
m0005,
m0006,
m0007,
m0008,
m0009,
m0010
    }
  }
  