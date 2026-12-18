export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'CivicPulse API',
    version: '1.0.0',
    description:
      'REST API for CivicPulse: AI-Powered Urban Waste & Monsoon Flood Early Warning Portal (Mangaluru). Ward boundaries are the verified KGIS/KSRSAC MCC export; report wards are detected server-side from coordinates. Cookie-based JWT auth with double-submit CSRF protection (X-CSRF-Token header).',
  },
  servers: [{ url: '/api/v1', description: 'API v1' }],
  components: {
    securitySchemes: {
      cookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'cp_access',
      },
      csrfHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'X-CSRF-Token',
      },
    },
  },
  paths: {
    '/auth/csrf': {
      get: { summary: 'Issue a CSRF cookie and token', tags: ['Auth'], responses: { '200': { description: 'CSRF token' } } },
    },
    '/auth/wards': {
      get: { summary: 'List public Mangaluru wards for citizen signup', tags: ['Auth'], responses: { '200': { description: 'Ward options' } } },
    },
    '/auth/register': {
      post: { summary: 'Register a new citizen account', tags: ['Auth'], responses: { '201': { description: 'Citizen registered' } } },
    },
    '/auth/login': {
      post: { summary: 'Sign in with email and password', tags: ['Auth'], responses: { '200': { description: 'Authenticated' } } },
    },
    '/auth/refresh': {
      post: { summary: 'Rotate refresh token and issue new access cookie', tags: ['Auth'], responses: { '200': { description: 'Refreshed' } } },
    },
    '/auth/logout': {
      post: { summary: 'Sign out and revoke refresh token', tags: ['Auth'], responses: { '200': { description: 'Signed out' } } },
    },
    '/auth/me': {
      get: { summary: 'Get authenticated user profile', tags: ['Auth'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Current user' } } },
    },
    '/auth/forgot-password': {
      post: { summary: 'Request password reset email', tags: ['Auth'], responses: { '200': { description: 'Accepted' } } },
    },
    '/auth/reset-password': {
      post: { summary: 'Reset password using emailed token', tags: ['Auth'], responses: { '200': { description: 'Password updated' } } },
    },
    '/admin/users': {
      get: { summary: 'List users (Admin)', tags: ['Admin Users'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Paginated users' } } },
      post: { summary: 'Create admin or citizen user (Admin)', tags: ['Admin Users'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '201': { description: 'Created' } } },
    },
    '/admin/users/{id}': {
      patch: { summary: 'Update role, active status, unlock, or reset password (Admin)', tags: ['Admin Users'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Updated' } } },
    },
    '/wards': {
      get: { summary: 'List all 60 verified MCC wards with latest risk and weather', tags: ['Wards'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Ward list' } } },
    },
    '/wards/geojson': {
      get: { summary: 'Download verified KGIS ward boundary polygons with provenance metadata', tags: ['Wards GIS'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'FeatureCollection' } } },
    },
    '/wards/lookup': {
      get: { summary: 'Detect the authoritative ward for lat/lng using KGIS point-in-polygon', tags: ['Wards GIS'], security: [{ cookieAuth: [] }], parameters: [{ in: 'query', name: 'lat', required: true, schema: { type: 'number' } }, { in: 'query', name: 'lng', required: true, schema: { type: 'number' } }], responses: { '200': { description: 'Ward or outsideCity result' } } },
    },
    '/wards/map/stats': {
      get: { summary: 'Get non-personal live complaint counts by verified ward for maps', tags: ['Wards GIS'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Ward complaint aggregates' } } },
    },
    '/wards/{id}': {
      get: { summary: 'Get ward details, weather, and latest risk score', tags: ['Wards'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Ward details' } } },
    },
    '/wards/{id}/risk': {
      get: { summary: 'Get ward flood risk score, factors, plain-language why, stale/simulated flags, and 24h history', tags: ['Wards'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Ward risk outlook' } } },
    },
    '/admin/overview': {
      get: { summary: 'Live admin KPIs, 7-day trend, and top 6 risky wards (30s cached)', tags: ['Admin Analytics'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Overview dashboard' } } },
    },
    '/admin/activity': {
      get: { summary: 'Filterable daily activity log from audit_log with readable sentences', tags: ['Admin Analytics'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Paginated activity' } } },
    },
    '/admin/activity/summary': {
      get: { summary: 'Counts per action type and role for an Asia/Kolkata date', tags: ['Admin Analytics'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Activity summary' } } },
    },
    '/admin/reports/weekly': {
      get: { summary: 'List or lookup weekly reports (IST Monday-Sunday)', tags: ['Admin Weekly'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Weekly reports' } } },
    },
    '/admin/reports/weekly/generate': {
      post: { summary: 'Generate a weekly report on demand and optionally email admins', tags: ['Admin Weekly'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '201': { description: 'Weekly report created' } } },
    },
    '/admin/reports/weekly/{id}/export': {
      get: { summary: 'Download weekly report as CSV or PDF', tags: ['Admin Weekly'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'CSV or PDF stream' } } },
    },
    '/admin/wards/risk': {
      get: { summary: 'Get live or simulated flood risk across all wards (Admin)', tags: ['Admin Risk'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'All ward risks' } } },
    },
    '/admin/settings': {
      get: { summary: 'Get non-secret runtime settings and simulation state (Admin)', tags: ['Admin Risk'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Runtime settings' } } },
    },
    '/admin/risk/recompute': {
      post: { summary: 'Fetch Open-Meteo weather and recompute ward risk scores (Admin)', tags: ['Admin Risk'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Recomputed risks' } } },
    },
    '/admin/simulation': {
      post: { summary: 'Start temporary demo rainfall simulation mode (Admin)', tags: ['Admin Risk'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Simulation active' } } },
      delete: { summary: 'Stop active rainfall simulation mode (Admin)', tags: ['Admin Risk'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Simulation stopped' } } },
    },
    '/admin/alerts': {
      post: { summary: 'Issue a manual ward or city-wide alert and notify citizens (Admin)', tags: ['Admin Alerts'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '201': { description: 'Alert issued' } } },
    },
    '/alerts': {
      get: { summary: 'List active alerts (optionally filtered by ward_id)', tags: ['Alerts'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Paginated alerts' } } },
    },
    '/notifications': {
      get: { summary: 'List current user notifications', tags: ['Notifications'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Paginated notifications' } } },
    },
    '/notifications/read-all': {
      patch: { summary: 'Mark all unread notifications as read', tags: ['Notifications'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Updated count' } } },
    },
    '/notifications/{id}': {
      patch: { summary: 'Mark notification read or unread', tags: ['Notifications'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Updated notification' } } },
    },
    '/reports': {
      post: { summary: 'Submit a geolocated report; lat/lng are required and the ward is detected server-side (client wardId ignored). Optional EXIF-stripped photo.', tags: ['Reports'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '201': { description: 'Report created' }, '400': { description: 'Missing coordinates or point outside MCC boundaries' } } },
    },
    '/me/dashboard': {
      get: { summary: 'Get citizen ward risk, alerts, report counts, and unread notifications', tags: ['Citizen'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Dashboard data' } } },
    },
    '/me/ward': {
      patch: { summary: 'Update citizen default ward', tags: ['Citizen'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Ward updated' } } },
    },
    '/me/reports': {
      get: { summary: 'List authenticated citizen own reports (paginated, status filter)', tags: ['Citizen'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Paginated own reports' } } },
    },
    '/me/reports/{id}': {
      get: { summary: 'Get own report details with status history timeline (404 if not owner)', tags: ['Citizen'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Report detail' }, '404': { description: 'Not found' } } },
    },
    '/admin/reports': {
      get: { summary: 'Search, filter (ward/category/severity/status), sort, and paginate all ward reports (Admin)', tags: ['Admin Reports'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Paginated reports' } } },
    },
    '/admin/reports/map': {
      get: { summary: 'Privacy-safe map markers: report id, category, status, severity, ward, and coordinates only (Admin)', tags: ['Admin Reports'], security: [{ cookieAuth: [] }], responses: { '200': { description: 'Map marker feed' } } },
    },
    '/admin/reports/bulk': {
      patch: { summary: 'Bulk update report statuses and notify reporters (Admin)', tags: ['Admin Reports'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Bulk updated' } } },
    },
    '/admin/reports/{id}': {
      patch: { summary: 'Update report status, assignee, and note with history & notification (Admin)', tags: ['Admin Reports'], security: [{ cookieAuth: [] }, { csrfHeader: [] }], responses: { '200': { description: 'Updated report' } } },
    },
  },
};
