<?php
/**
 * Shared NWS proxy helpers.
 */

define('BETTER_WEATHER_UA', 'BetterWeather/1.0 (https://github.com/garymazzeo/better-weather; local-dev)');

/** How long to wait before trying a failed request again, in seconds. */
define('BETTER_WEATHER_RETRY_DELAY', 1);

/**
 * Fetch a URL from api.weather.gov with required User-Agent. Tries once more if NWS has a
 * server error or the connection fails, but not after a timeout.
 *
 * @param int $seconds the time limit, for both tries together
 * @return array{ok: bool, status: int, body: string, content_type: string|null}
 */
function better_weather_nws_request(string $url, int $seconds = 30): array
{
    if (!function_exists('curl_init')) {
        return ['ok' => false, 'status' => 500, 'body' => '', 'content_type' => null];
    }

    $deadline = microtime(true) + $seconds;
    $try = better_weather_nws_try($url, $seconds, 1);
    $canRetry = $try['error'] !== 0 ? $try['error'] !== CURLE_OPERATION_TIMEDOUT : $try['status'] >= 500;
    $secondsLeft = $deadline - microtime(true) - BETTER_WEATHER_RETRY_DELAY;
    if ($canRetry && $secondsLeft > 0.1) {
        sleep(BETTER_WEATHER_RETRY_DELAY);
        $try = better_weather_nws_try($url, $secondsLeft, 2);
    }

    if ($try['error'] !== 0) {
        return ['ok' => false, 'status' => 502, 'body' => '', 'content_type' => null];
    }

    $status = $try['status'];
    return [
        'ok' => $status >= 200 && $status < 300,
        'status' => $status,
        'body' => $try['body'],
        'content_type' => $try['content_type'],
    ];
}

/**
 * Send one request, and log it if it fails.
 *
 * @return array{error: int, status: int, body: string, content_type: string|null} error is
 *   curl's error number, or 0 if NWS answered
 */
function better_weather_nws_try(string $url, float $seconds, int $attempt): array
{
    $id = '-';
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT_MS => (int) ($seconds * 1000),
        CURLOPT_HTTPHEADER => [
            'Accept: application/geo+json',
            'User-Agent: ' . BETTER_WEATHER_UA,
        ],
        CURLOPT_HEADERFUNCTION => function ($ch, string $line) use (&$id): int {
            /* NWS asks for this when a problem is reported */
            if (preg_match('/^x-correlation-id:\s*(\S+)/i', $line, $match)) {
                $id = $match[1];
            }
            return strlen($line);
        },
    ]);

    $body = curl_exec($ch);
    $error = curl_errno($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);

    /* 404 is normal for a location that NWS doesn't cover */
    if ($error !== 0 || ($status >= 400 && $status !== 404)) {
        /* Without the coordinates in /points, which show where the visitor is */
        $path = preg_replace('#^/points/.*#', '/points/[hidden]', (string) parse_url($url, PHP_URL_PATH));
        error_log(sprintf(
            'NWS request failed: status=%d curl=%d (%s) time=%.1fs attempt=%d id=%s %s',
            $status,
            $error,
            curl_strerror($error),
            curl_getinfo($ch, CURLINFO_TOTAL_TIME),
            $attempt,
            $id,
            $path
        ));
    }

    return [
        'error' => $error,
        'status' => $status,
        'body' => (string) $body,
        'content_type' => curl_getinfo($ch, CURLINFO_CONTENT_TYPE) ?: null,
    ];
}

/**
 * Tell browsers not to keep a response, since forecasts go out of date. Apache can
 * add its own caching time to any response without Expires, so both are needed.
 */
function better_weather_no_store(): void
{
    header('Cache-Control: no-store');
    header('Expires: Thu, 01 Jan 1970 00:00:00 GMT');
}

function better_weather_json_error(int $httpStatus, string $message): void
{
    http_response_code($httpStatus);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => $message], JSON_UNESCAPED_UNICODE);
}
