import path from "node:path"

const SESSION_MAX_AGE = 86400 * 10 * 1000
const root = (dir) => path.resolve(process.cwd(), dir)

//
// Notice `miolo` has support for `.env` files
// If you want to use it, just create a `.env` file in the root of your project
// and set the variables you want to use.
// Then you can configure miolo using process.env.WHATEVER.

export default function make_config_defaults() {
  return {
    name: process.env.MIOLO_NAME || "miolo",
    http: {
      port: process.env?.MIOLO_PORT || 8001,
      hostname:
        process.env?.IS_DOCKER === "true"
          ? process.env?.MIOLO_HOSTNAME_DOCKER || "0.0.0.0"
          : process.env?.MIOLO_HOSTNAME || "localhost",

      ssl: undefined,
      //ssl: {
      //    key: fs.readFileSync('.../key.pem'),
      //    cert: fs.readFileSync('.../cert.pem'),
      // }

      catcher_url: "/sys/jserror",
      catcher: {
        // Require authenticated session when auth middleware is enabled (set false to allow anonymous reports)
        requireAuth: undefined,
        max: parseInt(process.env.MIOLO_CATCHER_MAX || 10, 10),
        duration: parseInt(process.env.MIOLO_CATCHER_DURATION || 60 * 1000, 10)
      },

      static: {
        favicon: root("src/static/img/favicon.ico"),
        headers: {
          "/sw.js": {
            "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0"
          }
          //"/index.html": { "Cache-Control": "no-cache, max-age=0" },
          //"/": { "Cache-Control": "no-cache, max-age=0" }
        },
        folders: {
          "/build/cli": root("build/cli"),
          "/static": root("src/static"),
          "/": root("src/static/public")
        }
      },

      // cors can be:
      //   - false (default)
      //   - simple    (assigns Access-Control-Allow-Origin='*')
      //   - true      enable @koa/cors
      //   - {options} enable @koa/cors and use the custom options
      //
      cors:
        process.env.MIOLO_HTTP_CORS === "true"
          ? true
          : process.env.MIOLO_HTTP_CORS === "simple"
            ? "simple"
            : false,

      // Security headers (set to false to disable, or pass object to customize)
      securityHeaders: {
        frameOptions: "DENY",
        referrerPolicy: "strict-origin-when-cross-origin",
        permissionsPolicy: "camera=(), microphone=(), geolocation=()",
        hsts: "max-age=31536000; includeSubDomains",
        csp: undefined
      },

      // CSRF protection via Fetch Metadata (Sec-Fetch-Site) and Origin check on POST/PUT/PATCH/DELETE
      csrf: {
        enabled: true,
        allowedOrigins: undefined,
        exemptPaths: []
      },

      // Body parser limits (override per app if larger payloads are required)
      body: {
        formLimit: process.env.MIOLO_BODY_FORM_LIMIT || "1mb",
        jsonLimit: process.env.MIOLO_BODY_JSON_LIMIT || "1mb",
        textLimit: process.env.MIOLO_BODY_TEXT_LIMIT || "1mb",
        bufferLimit: process.env.MIOLO_BODY_BUFFER_LIMIT || "1mb"
      },

      // proxy can be:
      //   - false
      //   - true             trust reverse proxy headers (X-Forwarded-For / X-Forwarded-Proto)
      //   - { path, target } enable outbound koa-proxies (mounted after security & auth layers)
      proxy: process.env.MIOLO_HTTP_PROXY === "true",
      // Number of trusted reverse-proxy hops when proxy === true (default: 1, e.g. NGINX -> miolo)
      maxIpsCount: parseInt(process.env.MIOLO_HTTP_PROXY_HOPS || 1, 10),
      // Set true only if your reverse proxy always overwrites X-Real-IP and omits X-Forwarded-For
      trustXRealIp: process.env.MIOLO_HTTP_TRUST_X_REAL_IP === "true",

      ratelimit: {
        max: parseInt(process.env.MIOLO_RATELIMIT_MAX || 1000, 10),
        duration: parseInt(process.env.MIOLO_RATELIMIT_DURATION || 60 * 1000, 10), // miliseconds
        errorMessage: "Rate Limit reached",
        //whitelist: (ctx) => false,
        //blacklist: (ctx) => false,
        whitelist_ips: process.env.MIOLO_RATELIMIT_WHITELIST_IPS?.split(",") || [],
        blacklist_ips: process.env.MIOLO_RATELIMIT_BLACKLIST_IPS?.split(",") || [],
        ipsum_folder: "/var/ipsum", // https://github.com/stamparm/ipsum
        auth: {
          max: parseInt(process.env.MIOLO_RATELIMIT_AUTH_MAX || 20, 10),
          duration: parseInt(process.env.MIOLO_RATELIMIT_AUTH_DURATION || 15 * 60 * 1000, 10)
          // Extra POST paths to protect in addition to passport local_url_login (e.g. ["/api/user/forgot"])
          // paths: []
        },
        // Auto-ban IPs after repeated scanner probes (.php, /.git, /.env, /wp-*) or unauthenticated API 404/405
        autoban: {
          enabled: process.env.MIOLO_AUTOBAN_ENABLED !== "false",
          maxStrikes: parseInt(process.env.MIOLO_AUTOBAN_MAX_STRIKES || 5, 10),
          windowMs: parseInt(process.env.MIOLO_AUTOBAN_WINDOW_MS || 10 * 60 * 1000, 10),
          banDuration: parseInt(process.env.MIOLO_AUTOBAN_DURATION || 24 * 60 * 60 * 1000, 10)
          // extraProbePatterns: []
        }
      },

      request: {
        lazy: parseInt(process.env.MIOLO_REQUEST_LAZY || 1, 10), // seconds to consider lazy a request
        slow: parseInt(process.env.MIOLO_REQUEST_SLOW || 2, 10), // seconds to consider slow a request
        onStart: undefined,
        // (ctx, times) => { return begin_result}
        onDone: undefined,
        // (ctx, begin_result, times) => {},
        geoip: {
          enabled: process.env.MIOLO_GEOIP_ENABLED === "true",
          db: process.env.MIOLO_GEOIP_DB,
          local_ips: process.env.MIOLO_GEOIP_LOCAL_IPS?.split(",") || ["127.0.0.1"]
        }
      }
    },
    session: {
      salt: process.env.MIOLO_SESSION_SALT || undefined,
      secret: process.env.MIOLO_SESSION_SECRET || undefined,
      options: {
        /** (string) cookie key (default is koa.sess) */
        key: process.env.MIOLO_SESSION_KEY || `${process.env.MIOLO_NAME || "koa"}.sess`,
        /** (number || 'session') maxAge in ms (default is 1 days) */
        /** 'session' will result in a cookie that expires when session/browser is closed */
        /** Warning: If a session cookie is stolen, this cookie will never expire */
        maxAge: parseInt(process.env.MIOLO_SESSION_MAX_AGE || SESSION_MAX_AGE, 10),

        /** (boolean) automatically commit headers (default true) */
        //autoCommit: true,

        /** (boolean) can overwrite or not (default true) */
        //overwrite: true,

        /** (boolean) httpOnly or not (default true) */
        //httpOnly: true,

        /** (boolean) signed or not (default true) */
        //signed: true,

        /** (boolean) Force a session identifier cookie to be set on every response. The expiration is reset to the original maxAge, resetting the expiration countdown. (default is false) */
        //rolling: false,

        /** (boolean) renew session when session is nearly expired, so we can always keep user logged in. (default is false)*/
        renew: process.env?.MIOLO_SESSION_RENEW === "true",

        /** (boolean) secure cookie*/
        /** Defaults to true in production when MIOLO_SESSION_SECURE is unset, false in dev. */
        secure:
          process.env?.MIOLO_SESSION_SECURE !== undefined
            ? process.env.MIOLO_SESSION_SECURE === "true"
            : process.env.NODE_ENV === "production",

        /** (string) session cookie sameSite options (default null, don't set it) */
        /** NOTE: Google Auth requires 'lax'  */
        sameSite: process.env.MIOLO_SESSION_SAME_SITE || "lax" // 'strict',
      }
    },
    db: {
      config: {
        dialect: process.env.MIOLO_DB_DIALECT || "postgres",
        host:
          process.env?.IS_DOCKER === "true"
            ? process.env.MIOLO_DB_DOCKER_HOST || "postgres"
            : process.env.MIOLO_DB_HOST || "localhost",
        port: process.env.MIOLO_DB_PORT || 5432,
        database: process.env.MIOLO_DB_DATABASE,
        filename: process.env.MIOLO_DB_FILENAME,
        user: process.env.MIOLO_DB_USER,
        password: process.env.MIOLO_DB_PASSWORD,
        // Maximum number of connection in pool
        max: parseInt(process.env.MIOLO_DB_POOL_MAX || 5, 10),
        // Minimum number of connection in pool
        min: parseInt(process.env.MIOLO_DB_POOL_MIN || 0, 10),
        // The maximum time, in milliseconds, that a connection can be idle before being released.
        // Use with combination of evict for proper working,
        //   for more details read https://github.com/coopernurse/node-pool/issues/178#issuecomment-327110870,
        idleTimeoutMillis: parseInt(process.env.MIOLO_DB_POOL_IDLE_TIMEOUT_MS || 10000, 10)
      },
      options: {
        tables: []

        // cache:
        // Refer to top level cache option
        // cache: {...}

        // log:
        // We will pass, on the fly, miolo logger to calustra
        // But specifying a level here, we can customize the level only for db/calustra actions
        // log: 'silly',
      }
    },
    routes: {
      bodyField: undefined,

      // auth: {
      //   require: false,     // true / false / 'read-only'
      //   action: 'redirect', // 'error'
      //   redirect_url: '/',
      //   error_code: 401
      // },
      // before: async (ctx) => {return bool} // If bool false, query callback not run
      //         it can also be an array of functions
      // after : async (ctx, data) => {return modified_data}
      //         it can also be an array of functions

      crud: [
        {
          prefix: "",
          routes: [
            /*
          name: '',
          url: '/../..', // default to 'name'
          mode: 'r/w/rw',
          bodyField: '',

          useUserFields: {
            use: false,
            fieldNames: {
              created_by: 'created_by', 
              last_update_by: 'last_update_by'
            }
          }
          auth: ...,
          before: ...,
          after : ...
        */
          ]
        }
      ],
      queries: [
        /*
        {
          prefix: '',
          auth: ...,
          before: ...,
          after : ...

          routes: [
            {
              url: '/../..',
              method: 'GET/POST',
              callback: async (ctx, params) => { 
                return {ok: true/false, data|error} 
                // or:
                //  return <anything>
                //  and milo will wrap into {ok: true, data: <anything>}
                // or by yourself:
                // ctx.body = {ok: true/false, data|error}
                //  (you may want {keep_body: true})
              } ,  
              auth: ...,
              before:  async (ctx) => { return true/false } or array of functions,
              after :  async (ctx, data) => { return data } or array of functions,
              schema: {
                input: a Joi schema for validating input data,
                output: a Joi schema for validating output data,
              }
              keep_body: false by default. If true, miolo wont ensure ctx.body after callback.
            },          
          ], 
        },
      */
      ]
    },
    log: {
      level:
        process.env.MIOLO_LOG_LEVEL || (process.env.NODE_ENV === "production" ? "info" : "debug"),
      format: {
        locale: "en-GB"
      },
      console: {
        enabled: process.env.MIOLO_LOG_CONSOLE_ENABLED === "true",
        level:
          process.env.MIOLO_LOG_CONSOLE_LEVEL ||
          process.env.MIOLO_LOG_LEVEL ||
          (process.env.NODE_ENV === "production" ? "info" : "debug")
      },
      file: {
        enabled: process.env.MIOLO_LOG_FILE_ENABLED === "true",
        level:
          process.env.MIOLO_LOG_FILE_LEVEL ||
          process.env.MIOLO_LOG_LEVEL ||
          (process.env.NODE_ENV === "production" ? "info" : "debug"),
        filename: process.env.MIOLO_LOG_FILE_PATH || "/var/log/afialapis/%MIOLO%.log",

        //frequency: undefined,
        //datePattern: 'YYYY-MM-DD',
        zippedArchive: true,

        maxsize: 1024 * 1024 * 20,
        maxFiles: 20,

        //maxSize: '20m',
        ///maxFiles: '10d',

        //filename: '/var/log/afialapis/%MIOLO%.%DATE%.log',
        //auditFile: '/var/log/afialapis/%MIOLO%.audit.json',
        //createSymlink: true,
        //symlinkName: '%MIOLO%.log'

        hup_patch: false
      },
      mail: {
        enabled: process.env.MIOLO_LOG_MAIL_ENABLED
          ? process.env.MIOLO_LOG_MAIL_ENABLED === "true"
          : false,
        level: process.env.MIOLO_LOG_MAIL_LEVEL || process.env.MIOLO_LOG_LEVEL || "warn",
        name: process.env.MIOLO_NAME || "miolo",
        from: process.env.MIOLO_LOG_MAIL_FROM || "noreply@mail.com",
        to: process.env.MIOLO_LOG_MAIL_TO || "noreply@mail.com"
      }
    },
    mail: {
      silent: process.env.MIOLO_MAILER_SILENT === "true",
      options: {
        //
        // General options
        //
        // port – is the port to connect to (defaults to 587 when secure is false, or 465 when true)
        port: parseInt(process.env.MIOLO_MAILER_PORT || 587, 10),
        // host – is the hostname or IP address to connect to (defaults to ‘localhost’)
        host: process.env.MIOLO_MAILER_HOST || "mail.com",
        // auth – defines authentication data
        //        If authentication data is not present, the connection is considered authenticated from the start.
        //        Otherwise you would need to provide the authentication options object.
        //   - type indicates the authetication type, defaults to ‘login’, other option is ‘oauth2’
        //   - user is the username
        //   - pass is the password for the user if normal login is used
        // authMethod – defines preferred authentication method, defaults to ‘PLAIN’
        authMethod: process.env.MIOLO_MAILER_AUTH_METHOD || "PLAIN",
        ...(process.env.MIOLO_MAILER_AUTH_METHOD === "LOGIN"
          ? {
              auth: {
                user: process.env.MIOLO_MAILER_SMTP_USER || "noreply@mail.com",
                pass: process.env.MIOLO_MAILER_SMTP_PASS || "****",
                type: "login"
              },
              secure: process.env.MIOLO_MAILER_SECURE !== "false"
            }
          : {
              secure: process.env.MIOLO_MAILER_SECURE === "true"
            }),

        //
        // TLS options
        //
        // secure – if true the connection will use TLS when connecting to server.
        //          If false (the default) then TLS is used if server supports the STARTTLS extension.
        //          In most cases set this value to true if you are connecting to port 465. For port 587 or 25 keep it false
        //    ** Setting secure to false does not mean that you would not use an encrypted connection. Most SMTP servers allow
        //       connection upgrade via STARTTLS command but to use this you have to connect using plaintext first

        // tls – defines additional node.js TLSSocket options to be passed to the socket constructor.
        // Validate TLS certificates by default to prevent SMTP MitM attacks.
        tls: {
          rejectUnauthorized: process.env.MIOLO_MAILER_TLS_REJECT_UNAUTHORIZED !== "false"
        },
        ...(process.env.MIOLO_MAILER_REQUIRE_TLS === "true" ? { requireTLS: true } : {}),
        // ignoreTLS – if this is true and secure is false then TLS is not used even if the server supports STARTTLS extension
        // ** ignoreTLS: false,
        // requireTLS – if this is true and secure is false then Nodemailer tries to use STARTTLS even
        //              if the server does not advertise support for it. If the connection can not be encrypted then message is not sent
        // ** requireTLS: true,
        //
        // Connection options
        //
        // name – optional hostname of the client, used for identifying to the server, defaults to hostname of the machine
        // ** name: ,
        // localAddress – is the local interface to bind to for network connections
        // ** localAddress: ,
        // connectionTimeout – how many milliseconds to wait for the connection to establish
        // ** connectionTimeout: ,
        // greetingTimeout – how many milliseconds to wait for the greeting after connection is established
        // ** greetingTimeout: ,
        // socketTimeout – how many milliseconds of inactivity to allow
        // ** socketTimeout: ,
        //
        // Debug options
        //
        // logger – optional bunyan compatible logger instance. If set to true then logs to console.
        //          If value is not set or is false then nothing is logged
        logger: false,
        // debug – if set to true, then logs SMTP traffic, otherwise logs only transaction events
        debug: false,
        //
        // Security options
        //
        // disableFileAccess – prevent Nodemailer from reading arbitrary local files via attachments/content
        disableFileAccess: true,
        // disableUrlAccess – prevent Nodemailer from fetching arbitrary remote URLs (SSRF protection)
        disableUrlAccess: true

        //
        // Pooling options
        //
        // pool – see Pooled SMTP for details about connection pooling : https://nodemailer.com/smtp/pooled/
        //
        // Proxy options
        //
        // proxy – all SMTP based transports allow to use proxies for making TCP connections to servers.
        //         Read about proxy support in Nodemailer from here: https://nodemailer.com/smtp/proxies/
      },
      defaults: {
        name: process.env.MIOLO_NAME || "miolo",
        from: process.env.MIOLO_MAILER_FROM || "noreply@mail.com",
        to: process.env.MIOLO_MAILER_TO || "noreply@mail.com"
      }
    },
    auth: {
      //basic: {
      //  auth_user: async (username, password) => { return {id: 1} },
      //  realm: '',
      //  paths: [],
      //},
      //guest: {
      //  make_guest_token: undefined,   // (session) => ''
      //  verify_guest_token: undefined  // required when make_guest_token is set: (token, session) => boolean
      //},
      //passport: {
      //  get_user_id:  (user, done, ctx) => done(null, user.id), // default
      //  find_user_by_id: (id, done, ctx) => done(null, {id: 1}),  // ok=> done(null, user)  err=> done(error, null)
      //  local_auth_user: (username, password, done, ctx) => done(null, {id: 1})
      //                   auth  => done(null, user)
      //                   noauth=> done(null, false, {message: ''})
      //                   err   => done(error, null)
      //  local_url_login : '/login',
      //  local_url_logout: '/logout',
      //  local_url_login_redirect: '/
      //  local_url_logout_redirect: '/'
      //  google_auth_user: (accessToken, refreshToken, profile, done, ctx) => done(null, {id: 1})
      //                   auth  => done(null, user)
      //                   noauth=> done(null, false, {message: ''})
      //                   err   => done(error, null)
      //  google_client_id: 'your-google-client-id',
      //  google_client_secret: 'your-google-client-secret',
      //  google_url_login : '/auth/google',
      //  google_url_callback : '/auth/google/callback',
      //  google_url_logout: '/logout',
      //  google_url_login_redirect: undefined
      //  google_url_logout_redirect: '/'
      //}
    },

    middlewares: [
      // async (ctx, next) => {}
      // Remember to call `await next()`
    ],
    cron: [
      // {
      //   name,
      //   cronTime,
      //   onTick: async (miolo, onComplete),
      //      Notice that if task runs too fast, you may see that
      //       onTick is actually never run, but onComplete is.
      //      Consider passing a higher interval on cronTime
      //   onComplete: async (miolo),
      //   timezone, context, runOnInit, utcOffset, unrefTimeout
      // }
      // check https://github.com/kelektiv/node-cron#readme
      //
      // https://crontab.guru/
    ],

    cache: {
      // Default options passed to cacheiro for
      // every other cache
      default: {
        type: process.env.MIOLO_CACHE_TYPE || "combined",
        redis: {
          host:
            process.env?.IS_DOCKER === "true"
              ? process.env.MIOLO_REDIS_HOSTNAME_DOCKER || "redis"
              : process.env.MIOLO_REDIS_HOSTNAME || "127.0.0.1",
          port: parseInt(process.env.MIOLO_REDIS_PORT || 6379, 10),
          username: process.env.MIOLO_REDIS_USERNAME || process.env.REDIS_USERNAME || undefined,
          password: process.env.MIOLO_REDIS_PASSWORD || process.env.REDIS_PASSWORD || undefined,
          tls: process.env.MIOLO_REDIS_TLS === "true"
        },
        version: parseInt(process.env.MIOLO_CACHE_VERSION || 1, 10),
        clean: false
      },

      // specific cache options for calustra
      calustra: {
        namespace: "miolo-calustra",
        ttl: parseInt(process.env.MIOLO_CACHE_CALUSTRA_TTL || 86400 * 1000, 10),
        version: parseInt(
          process.env.MIOLO_CACHE_CALUSTRA_VERSION || process.env.MIOLO_CACHE_VERSION || 1,
          10
        )
      },

      // specific cache options for koa-session
      session: {
        namespace: "miolo-session",
        ttl: parseInt(
          process.env.MIOLO_CACHE_SESSION_TTL ||
            process.env.MIOLO_SESSION_MAX_AGE ||
            SESSION_MAX_AGE,
          10
        ),
        version: parseInt(
          process.env.MIOLO_CACHE_SESSION_VERSION || process.env.MIOLO_CACHE_VERSION || 1,
          10
        )
      },

      // specific cache options for miolo-cache-mother (stores cache names and versions:*)
      // When default.type is "combined", mother defaults to "redis" so external processes
      // (like miolo_cron) share fresh versions:* without stale local RAM copies.
      // mother: {
      //   type: "redis",
      //   namespace: "miolo-cache-mother"
      // },

      // custom cache instances
      // will be inited by miolo, and available through ctx.miolo.cache.get_cache('name')
      custom: {
        // <name>: {options}
      }
    },

    socket: {
      enabled: false,
      // Require an authenticated session to connect (defaults to true when session store is configured)
      requireAuth: undefined,
      // Optional list/predicate of allowed Origin values (defaults to same-origin matching Host)
      allowedOrigins: undefined,
      // Auto create rooms based on sessions
      // Enables targeting users via io.to('user_<id>'), io.emitSsrRefresh(..., { userIds }),
      // or ctx.miolo.ssr.invalidate(ctx, name, { userIds })
      userRooms: false,
      cli: {
        /**
         url: '',
         options: {}
        */
      },
      /*
      connection: (socket) => {},
      new_namespace: (namespace) => {},
      namespaces: [{  
        name,
        listener: async (ctx, data) => {}
      }]
      */
      ssr: {
        enabled: true,
        namespace: "ssr"
      }
    },

    build: {
      client:
        process.env.NODE_ENV === "production"
          ? `${process.env.MIOLO_BUILD_CLIENT_DEST || "./build/cli"}/${process.env.MIOLO_NAME || "miolo"}.${process.env.MIOLO_BUILD_CLIENT_SUFFIX || "iife.bundle.min"}.js`
          : process.env.MIOLO_BUILD_CLIENT_ENTRY,

      html:
        process.env.MIOLO_BUILD_HTML_FILE === "false"
          ? ""
          : process.env.MIOLO_BUILD_HTML_FILE || "./src/cli/index.html",

      vite: {
        base: "/",
        root: "",
        watch: {
          // During tests we edit the files too fast and sometimes chokidar
          // misses change events, so enforce polling for consistency
          usePolling: true,
          interval: 100
        },
        ssr: {
          noExternal: ["miolo-react"]
        }
      },

      ssr: {
        server:
          process.env.NODE_ENV === "production"
            ? path.join(
                process.cwd(),
                `${process.env.MIOLO_BUILD_SERVER_DEST || "./build/server"}/entry-server.js`
              )
            : process.env.MIOLO_BUILD_SERVER_SSR_ENTRY || "./src/server/ssr/entry-server.jsx"
        // loader: async (ctx) => {}
      },

      dev: {
        watcher: {
          enabled: process.env.MIOLO_DEV_WATCH_ENABLED === "true",
          dirs:
            process.env.MIOLO_DEV_WATCH_DIRS?.split(",")?.map((dir) =>
              path.join(process.cwd(), dir)
            ) || []
        }
      }
    }
  }
}
