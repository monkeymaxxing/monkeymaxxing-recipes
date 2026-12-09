<?php
return ['name'=>'Customer portal', 'env'=>env('APP_ENV','production'), 'debug'=>false,
 'url'=>env('APP_URL','https://portal.example.com'), 'timezone'=>'UTC', 'locale'=>'en',
 'fallback_locale'=>'en','faker_locale'=>'en_US', 'key'=>'base64:'.base64_encode(hash('sha256', env('APP_KEY'), true)), 'cipher'=>'AES-256-CBC'];
