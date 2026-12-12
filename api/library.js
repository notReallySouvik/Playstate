const { handleApi } = require('../lib/api');
module.exports = (req, res) => handleApi(req, res, '/api/library', new URL(req.url, 'https://playstate.invalid').searchParams);
