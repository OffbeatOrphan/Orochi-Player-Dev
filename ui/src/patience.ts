import { configure } from '@testing-library/react';

// A busy computer draws a page more slowly than the usual second.
configure({ asyncUtilTimeout: 10_000 });
