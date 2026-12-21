import { Sequelize } from "sequelize";
import * as config from "../../../config/config.js";
const { database } = config.mode === "production" ? config.production : config.development;

const intEnv = (name, fallback) => {
    const n = Number.parseInt(process.env[name] ?? "", 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Pool sizing. Keep `instances x DB_POOL_MAX` comfortably below the server's
// max_connections (put ProxySQL / the provider's proxy in front when scaling out).
const POOL_MAX = intEnv("DB_POOL_MAX", 50);
const poolOptions = {
    max: POOL_MAX,
    // The pool refuses to start when min > max, so a small DB_POOL_MAX must pull min down with it.
    min: Math.min(intEnv("DB_POOL_MIN", 10), POOL_MAX),
    acquire: intEnv("DB_POOL_ACQUIRE_MS", 30000),
    idle: intEnv("DB_POOL_IDLE_MS", 10000),
    evict: 1000,
    handleDisconnects: true
};

// GROUP_CONCAT silently truncates at 1024 bytes by default, which cuts the
// `servicesList` JSON of salons with many services. Raise it per connection.
const GROUP_CONCAT_MAX_LEN = intEnv("DB_GROUP_CONCAT_MAX_LEN", 65535);

const sessionHooks = {
    afterConnect: async (conn) => {
        await new Promise((resolve) => {
            conn.query(`SET SESSION group_concat_max_len = ${GROUP_CONCAT_MAX_LEN}`, () => resolve());
        });
    }
};

const buildSequelize = ({ host, port, pool }) => new Sequelize({
    database: database.db_name,
    host,
    port,
    username: database.username,
    password: database.password,
    dialect: "mysql",
    timezone: '+05:30',
    logging: false,
    benchmark: false,
    pool,
    hooks: sessionHooks
});

//Declare & Assign Connection Variables
export const connection = buildSequelize({
    host: database.host,
    port: intEnv("DB_PORT", 3306),
    pool: poolOptions
});

/**
 * Optional read replica. Set DB_READ_HOST (and optionally DB_READ_PORT) to send
 * explicitly-routed, read-only queries (salon lists, search, categories,
 * banners, admin reports) to a replica. When it is not set this IS the primary
 * connection, so behaviour is unchanged.
 *
 * It is opt-in per query on purpose (Sequelize's automatic `replication` would
 * also send read-after-write SELECTs to a lagging replica). Never use it inside
 * a transaction and never for data a user just wrote (wallet, bookings).
 */
export const hasReadReplica = Boolean(process.env.DB_READ_HOST);
export const readConnection = hasReadReplica
    ? buildSequelize({
        host: process.env.DB_READ_HOST,
        port: intEnv("DB_READ_PORT", intEnv("DB_PORT", 3306)),
        pool: {
            ...poolOptions,
            max: intEnv("DB_READ_POOL_MAX", poolOptions.max),
            min: Math.min(intEnv("DB_READ_POOL_MIN", poolOptions.min), intEnv("DB_READ_POOL_MAX", poolOptions.max))
        }
    })
    : connection;

const poolMonitor = setInterval(() => {
    for (const [name, conn] of [["primary", connection], ["replica", hasReadReplica ? readConnection : null]]) {
        const pool = conn?.connectionManager?.pool;
        if (pool && pool.pending > 5) {
            console.warn(`⚠️ DB ${name} pool under pressure — pending: ${pool.pending}, borrowed: ${pool.borrowed}/${pool.size}`);
        }
    }
}, 10000);
poolMonitor.unref();

try {
    await connection.authenticate();
    console.log("Connection has been established successfully.");
} catch (error) {
    console.error("Unable to connect to the database:", error);
}

if (hasReadReplica) {
    try {
        await readConnection.authenticate();
        console.log("Read replica connection established.");
    } catch (error) {
        // Not fatal: callers fall back to the primary (see runRead below).
        console.error("Unable to connect to the read replica:", error);
    }
}

const REPLICA_DOWN_CODES = ["ECONNREFUSED", "ETIMEDOUT", "PROTOCOL_CONNECTION_LOST", "ENOTFOUND", "EHOSTUNREACH"];
const REPLICA_DOWN_ERRORS = [
    "SequelizeConnectionError",
    "SequelizeConnectionRefusedError",
    "SequelizeHostNotFoundError",
    "SequelizeConnectionAcquireTimeoutError"
];

/**
 * Run a read-only SQL query on the replica, falling back to the primary if the
 * replica is unreachable. `options` are Sequelize query options.
 */
export const runRead = async (sql, options = {}) => {
    if (!hasReadReplica) return connection.query(sql, options);
    try {
        return await readConnection.query(sql, options);
    } catch (error) {
        const code = error?.original?.code || error?.parent?.code;
        if (!REPLICA_DOWN_CODES.includes(code) && !REPLICA_DOWN_ERRORS.includes(error?.name)) throw error;
        console.warn("Read replica unavailable, falling back to primary:", error.message);
        return connection.query(sql, options);
    }
};

/** Close pools (graceful shutdown / tests). */
export const closeConnections = async () => {
    clearInterval(poolMonitor);
    await connection.close();
    if (hasReadReplica) await readConnection.close();
};

export const rootuser = config.defaultdata;
export const mailerFunction = config.mailTransporter;
export const mailerHost = config.mailTransporterHost;
