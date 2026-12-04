/*****
 License
 --------------
 Copyright © 2020-2025 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at

 http://www.apache.org/licenses/LICENSE-2.0

 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.

 Contributors
 --------------
 This is the official list of the Mojaloop project contributors for this file.
 Names of the original copyright holders (individuals or organizations)
 should be listed with a '*' in the first column. People who have
 contributed from an organization can be listed under the organization
 that actually holds the copyright for their contributions (see the
 Mojaloop Foundation for an example). Those individuals should have
 their names indented and be marked with a '-'. Email address can be added
 optionally within square brackets <email>.

 * Mojaloop Foundation
 - Name Surname <name.surname@mojaloop.io>

 * ModusBox
 - Georgi Georgiev <georgi.georgiev@modusbox.com>
 --------------
 ******/
'use strict'

const Test = require('tapes')(require('tape'))
const Sinon = require('sinon')
const Hapi = require('@hapi/hapi')
const ErrorHandling = require('@mojaloop/central-services-error-handling')

const { plugin } = require('#src/util/hapi/plugins/headerValidation')
const Participants = require('#src/util/participants')
const { protocolVersionsMap } = require('#src/util/headerValidation/index')
const { CLIENT_ID_HEADER, errorMessages } = require('#src/constants')
const { Headers } = require('#src/enums/http')
const { defaultHeaders, tryCatchEndTest } = require('#test/util/helper')
const {
  generateAcceptHeader,
  generateContentTypeHeader
} = require('../../headerValidation/support')

const resource = 'participants'

const init = async (needProxySourceValidation = false, proxies = undefined) => {
  const server = await new Hapi.Server()

  await server.register([{
    plugin,
    options: { needProxySourceValidation, ...(proxies && { proxies }) }
  }])

  // makes validation errors easier to inspect in server responses
  server.ext('onPreResponse', (req, h) => {
    if (req.response.name === 'FSPIOPError') {
      const { message, apiErrorCode, extensions } = req.response
      return h.response({ message, apiErrorCode, extensions }).code(apiErrorCode.httpStatusCode)
    }
    return h.continue
  })

  const handler = (request, h) => h.response().code(202)
  server.route([
    {
      method: 'get',
      path: `/${resource}`,
      handler
    },
    {
      method: 'put',
      path: `/${resource}`,
      handler
    },
    {
      method: 'put',
      path: `/${resource}/{Type}/{Id}`,
      handler
    },
    {
      method: 'post',
      path: `/${resource}`,
      handler
    },
    {
      method: 'get',
      path: '/unconfigured',
      handler
    }
  ])

  return server
}

const headersDto = ({
  source,
  destination = 'destination',
  proxy = '',
  xClientId = source
} = {}) => ({
  ...defaultHeaders(destination, resource, source),
  ...(proxy && { [Headers.FSPIOP.PROXY]: proxy }),
  ...(xClientId && { [CLIENT_ID_HEADER]: xClientId }),
  date: new Date().toUTCString()
})

Test('headerValidation plugin test', async (pluginTest) => {
  let sandbox

  pluginTest.beforeEach(t => {
    sandbox = Sinon.createSandbox()
    t.end()
  })

  pluginTest.afterEach(t => {
    sandbox.restore()
    t.end()
  })

  const server = await init()

  pluginTest.test('validation is not performed on unconfigured resources', async t => {
    const res = await server.inject({
      method: 'get',
      url: '/unconfigured',
      headers: {
        accept: generateAcceptHeader(resource, [1]),
        'content-type': generateContentTypeHeader(resource, 1),
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, 202)
    t.end()
  })

  pluginTest.test('accept validation is performed on get requests without an accept header', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.MISSING_ELEMENT
    const res = await server.inject({
      method: 'get',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.end()
  })

  pluginTest.test('accept validation is performed on post requests without an accept header', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.MISSING_ELEMENT
    const opts = {
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        date: new Date().toUTCString()
      }
    }
    const res = await server.inject({ ...opts, method: 'post' })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.is(payload.message, errorMessages.REQUIRE_ACCEPT_HEADER)
    t.end()
  })

  pluginTest.test('accept validation is not required for put requests without an accept header', async t => {
    const opts = {
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        date: new Date().toUTCString()
      }
    }
    const res = await server.inject({ ...opts, method: 'put' })
    t.is(res.payload, '')
    t.is(res.statusCode, 202)
    t.end()
  })

  pluginTest.test('MALFORMED_SYNTAX/INVALID_ACCEPT_HEADER', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.MALFORMED_SYNTAX
    const res = await server.inject({
      method: 'get',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: 'hello',
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.is(payload.message, errorMessages.INVALID_ACCEPT_HEADER)
    t.end()
  })

  pluginTest.test('UNACCEPTABLE_VERSION/REQUESTED_VERSION_NOT_SUPPORTED', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.UNACCEPTABLE_VERSION
    const res = await server.inject({
      method: 'put',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: generateAcceptHeader(resource, [5]),
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.is(payload.message, errorMessages.REQUESTED_VERSION_NOT_SUPPORTED)
    t.deepEqual(payload.extensions, protocolVersionsMap)
    t.end()
  })

  pluginTest.test('MALFORMED_SYNTAX/INVALID_CONTENT_TYPE_HEADER', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.MALFORMED_SYNTAX
    const res = await server.inject({
      method: 'put',
      url: `/${resource}`,
      headers: {
        'content-type': 'application/json',
        accept: generateAcceptHeader(resource, [1]),
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.is(payload.message, errorMessages.INVALID_CONTENT_TYPE_HEADER)
    t.end()
  })

  pluginTest.test('UNACCEPTABLE_VERSION/SUPPLIED_VERSION_NOT_SUPPORTED', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.UNACCEPTABLE_VERSION
    const res = await server.inject({
      method: 'put',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 5),
        accept: generateAcceptHeader(resource, [1]),
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.is(payload.message, errorMessages.SUPPLIED_VERSION_NOT_SUPPORTED)
    t.deepEqual(payload.extensions, protocolVersionsMap)
    t.end()
  })

  pluginTest.test('correctly validates longer routes', async t => {
    const res = await server.inject({
      method: 'put',
      url: `/${resource}/MSISDN/12346`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: generateAcceptHeader(resource, [1]),
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, 202)
    t.end()
  })

  pluginTest.test('correctly invalidates longer routes', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.UNACCEPTABLE_VERSION
    const res = await server.inject({
      method: 'put',
      url: `/${resource}/MSISDN/12346`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 5),
        accept: generateAcceptHeader(resource, [1]),
        date: new Date().toUTCString()
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.is(payload.message, errorMessages.SUPPLIED_VERSION_NOT_SUPPORTED)
    t.end()
  })

  pluginTest.test('accepts valid accept header on get request', async t => {
    const res = await server.inject({
      method: 'get',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: generateAcceptHeader(resource, [1]),
        date: new Date().toUTCString()
      }
    })
    t.is(res.payload, '')
    t.is(res.statusCode, 202)
    t.end()
  })

  pluginTest.test('accepts valid accept header without version', async t => {
    const res = await server.inject({
      method: 'get',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: `application/vnd.interoperability.${resource}+json`,
        date: new Date().toUTCString()
      }
    })
    t.is(res.payload, '')
    t.is(res.statusCode, 202)
    t.end()
  })

  pluginTest.test('MALFORMED_SYNTAX/INVALID_DATE_HEADER', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.MALFORMED_SYNTAX
    const res = await server.inject({
      method: 'put',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: generateAcceptHeader(resource, [1]),
        date: 'invalid-date'
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.is(payload.message, 'Invalid date header')
    t.end()
  })

  pluginTest.test('accepts valid date header', async t => {
    const res = await server.inject({
      method: 'put',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: generateAcceptHeader(resource, [1]),
        date: new Date().toUTCString()
      }
    })
    t.is(res.payload, '')
    t.is(res.statusCode, 202)
    t.end()
  })

  pluginTest.test('throws missing element error on missing date header', async t => {
    const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.MISSING_ELEMENT
    const res = await server.inject({
      method: 'put',
      url: `/${resource}`,
      headers: {
        'content-type': generateContentTypeHeader(resource, 1),
        accept: generateAcceptHeader(resource, [1])
      }
    })
    t.is(res.statusCode, fspiopCode.httpStatusCode)
    const payload = JSON.parse(res.payload)
    t.is(payload.apiErrorCode.code, fspiopCode.code)
    t.end()
  })

  pluginTest.test('validateProxySourceHeaders Tests -->', async vpshTests => {
    const proxies = { switchUrl: 'http://central-ledger', hubName: 'Hub', cacheConfig: { expiresIn: 1000, generateTimeout: 1000 } }
    const hubParticipants = {
      proxyAB: { name: 'proxyAB', isProxy: true, isActive: 1 },
      proxyOff: { name: 'proxyOff', isProxy: true, isActive: 0 },
      dfspA: { name: 'dfspA', isProxy: false, isActive: 1 },
      dfspB: { name: 'dfspB', isProxy: false, isActive: 1 }
    }
    const readHub = async (switchUrl, name) => hubParticipants[name] ?? null
    const participantsSandbox = Sinon.createSandbox()
    const initializeCache = participantsSandbox.stub(Participants, 'initializeCache').resolves(true)
    const getParticipant = participantsSandbox.stub(Participants, 'getParticipant').callsFake(readHub)

    const testServer = await init(true, proxies)
    const proxyRequest = (headers, server = testServer) => server.inject({ method: 'post', url: `/${resource}`, headers })
    const refusedProxyHeader = (t, { statusCode, result }) => {
      const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.VALIDATION_ERROR
      t.is(statusCode, fspiopCode.httpStatusCode)
      t.is(result?.apiErrorCode?.code, fspiopCode.code)
      t.is(result?.message, errorMessages.INVALID_PROXY_HEADER)
    }

    vpshTests.test('should start the participants cache with the hub name', tryCatchEndTest(async t => {
      t.true(initializeCache.calledWith(proxies.cacheConfig, Sinon.match({ hubName: 'Hub', hubNameRegex: Sinon.match.instanceOf(RegExp) })))
    }))

    vpshTests.test('should throw error if xClientId does not match source-header', tryCatchEndTest(async t => {
      const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.VALIDATION_ERROR

      const { statusCode, result } = await testServer.inject({
        method: 'get',
        url: `/${resource}`,
        headers: headersDto({ source: 'abc', xClientId: '123' })
      })
      t.is(statusCode, fspiopCode.httpStatusCode)
      t.is(result?.apiErrorCode?.code, fspiopCode.code)
      t.is(result?.message, errorMessages.INVALID_SOURCE_HEADER)
    }))

    vpshTests.test('should throw error if xClientId does not match proxy-header', tryCatchEndTest(async t => {
      const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.VALIDATION_ERROR

      const { statusCode, result } = await testServer.inject({
        method: 'get',
        url: `/${resource}`,
        headers: headersDto({ source: 'abc', proxy: 'proxyId' })
      })
      t.is(statusCode, fspiopCode.httpStatusCode)
      t.is(result?.apiErrorCode?.code, fspiopCode.code)
      t.is(result?.message, errorMessages.INVALID_PROXY_HEADER)
    }))

    vpshTests.test('should skip source-header validation if no xClientId', tryCatchEndTest(async t => {
      const { statusCode } = await testServer.inject({
        method: 'get',
        url: `/${resource}`,
        headers: headersDto({ xClientId: null, source: 'source' })
      })
      t.is(statusCode, 202)
    }))

    vpshTests.test('should pass validation if xClientId equals source-header', tryCatchEndTest(async t => {
      const dfspId = 'dfsp1'

      const { statusCode } = await testServer.inject({
        method: 'get',
        url: `/${resource}`,
        headers: headersDto({ xClientId: dfspId, source: dfspId })
      })
      t.is(statusCode, 202)
    }))

    vpshTests.test('should pass validation for an active proxy speaking for a DFSP outside this hub', tryCatchEndTest(async t => {
      getParticipant.resetHistory()

      const { statusCode } = await proxyRequest(headersDto({ proxy: 'proxyAB', xClientId: 'proxyAB', source: 'externalDfsp' }))
      t.is(statusCode, 202)
      t.true(getParticipant.calledWith(proxies.switchUrl, 'proxyAB'), 'reads the caller')
      t.true(getParticipant.calledWith(proxies.switchUrl, 'externalDfsp'), 'reads the source')
    }))

    vpshTests.test('should throw error if a participant that is not a proxy sends itself as proxy-header', tryCatchEndTest(async t => {
      getParticipant.resetHistory()

      refusedProxyHeader(t, await proxyRequest(headersDto({ proxy: 'dfspA', xClientId: 'dfspA', source: 'someName' })))
      t.true(getParticipant.calledOnceWithExactly(proxies.switchUrl, 'dfspA'), 'reads only the caller')
    }))

    vpshTests.test('should not start the participants cache if needProxySourceValidation is false', tryCatchEndTest(async t => {
      initializeCache.resetHistory()

      await init(false, proxies)
      t.true(initializeCache.notCalled)
    }))

    vpshTests.test('should throw error if a proxy names a DFSP of this hub as source-header', tryCatchEndTest(async t => {
      refusedProxyHeader(t, await proxyRequest(headersDto({ proxy: 'proxyAB', xClientId: 'proxyAB', source: 'dfspB' })))
    }))

    vpshTests.test('should throw error if an inactive proxy sends proxy-header', tryCatchEndTest(async t => {
      refusedProxyHeader(t, await proxyRequest(headersDto({ proxy: 'proxyOff', xClientId: 'proxyOff', source: 'externalDfsp' })))
    }))

    vpshTests.test('should throw error if proxy-header comes without source-header', tryCatchEndTest(async t => {
      const headers = headersDto({ proxy: 'proxyAB', xClientId: 'proxyAB', source: 'externalDfsp' })
      delete headers[Headers.FSPIOP.SOURCE]

      refusedProxyHeader(t, await proxyRequest(headers))
    }))

    vpshTests.test('should throw error on proxy-header if no proxies are configured', tryCatchEndTest(async t => {
      getParticipant.resetHistory()

      refusedProxyHeader(t, await proxyRequest(headersDto({ proxy: 'proxyAB', xClientId: 'proxyAB', source: 'externalDfsp' }), await init(true)))
      t.true(getParticipant.notCalled, 'reads no participants')
    }))

    vpshTests.test('should refuse proxy-header if the participants cannot be read', tryCatchEndTest(async t => {
      const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.SERVER_ERROR
      getParticipant.rejects(ErrorHandling.Factory.createFSPIOPError(fspiopCode, 'switch is unavailable'))

      try {
        const { statusCode, result } = await proxyRequest(headersDto({ proxy: 'proxyAB', xClientId: 'proxyAB', source: 'externalDfsp' }))
        t.is(statusCode, fspiopCode.httpStatusCode)
        t.is(result?.apiErrorCode?.code, fspiopCode.code)
      } finally {
        getParticipant.callsFake(readHub)
      }
    }))

    vpshTests.test('should throw error if proxy-header equals source-header', tryCatchEndTest(async t => {
      const fspiopCode = ErrorHandling.Enums.FSPIOPErrorCodes.VALIDATION_ERROR
      const sameId = 'dfspABC'

      const { statusCode, result } = await testServer.inject({
        method: 'get',
        url: `/${resource}`,
        headers: headersDto({ source: sameId, proxy: sameId, xClientId: sameId })
      })
      t.is(statusCode, fspiopCode.httpStatusCode)
      t.is(result?.apiErrorCode?.code, fspiopCode.code)
      t.is(result?.message, errorMessages.INVALID_PROXY_HEADER)
    }))

    vpshTests.test('should not throw error if needProxySourceValidation is false', tryCatchEndTest(async t => {
      const testServer = await init(false)

      const { statusCode } = await testServer.inject({
        method: 'get',
        url: `/${resource}`,
        headers: headersDto({ xClientId: '123', source: 'xyz' })
      })
      t.is(statusCode, 202)
    }))

    vpshTests.test('restore the participants stubs', t => {
      participantsSandbox.restore()
      t.end()
    })

    vpshTests.end()
  })

  await pluginTest.end()
})
